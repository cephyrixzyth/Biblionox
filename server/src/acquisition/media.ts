import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { unzipSync } from 'fflate'
import { parseOpf, type OpfData } from '../importers/opf.js'

const tools = new Map<string, string | null>()

/** Path of ffmpeg or ffprobe, or null when it isn't installed. FFMPEG_PATH and FFPROBE_PATH override. */
export function tool(name: 'ffmpeg' | 'ffprobe'): string | null {
  if (tools.has(name)) return tools.get(name)!
  const candidate = process.env[`${name.toUpperCase()}_PATH`] || name
  const ok = spawnSync(candidate, ['-version'], { stdio: 'ignore' }).status === 0
  tools.set(name, ok ? candidate : null)
  return tools.get(name)!
}

function run(cmd: string, args: string[], timeoutMs = 120_000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-20_000)))
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    child.on('error', reject)
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code: code ?? 1, stdout, stderr })
    })
  })
}

export interface Probe {
  durationSec?: number
  /** Tags by name in lower case. */
  tags: Record<string, string>
  /** The names as the file spells them. */
  names?: string[]
}

export async function probe(file: string): Promise<Probe | null> {
  const ffprobe = tool('ffprobe')
  if (!ffprobe) return null
  const out = await run(ffprobe, ['-v', 'error', '-show_entries', 'format=duration:format_tags:stream_tags', '-of', 'json', file], 30_000)
  if (out.code !== 0) return { tags: {} }
  const read = JSON.parse(out.stdout || '{}') as { format?: { duration?: string; tags?: Record<string, string> }; streams?: { tags?: Record<string, string> }[] }
  const f = read.format ?? {}
  // Ogg files keep the book's tags with the sound; elsewhere those only describe the track.
  if (/\.(ogg|oga|opus)$/i.test(file)) f.tags = { ...read.streams?.[0]?.tags, ...f.tags }
  const tags: Record<string, string> = {}
  for (const [k, v] of Object.entries(f.tags ?? {})) tags[k.toLowerCase()] = v
  return { durationSec: f.duration ? Number(f.duration) : undefined, tags, names: Object.keys(f.tags ?? {}) }
}

/** Decodes the first and last few seconds; returns what went wrong, or null when both decode cleanly. */
export async function decodeEdges(file: string, seconds = 5): Promise<string | null> {
  const ffmpeg = tool('ffmpeg')
  if (!ffmpeg) return null
  for (const [where, args] of [
    ['start', ['-t', String(seconds), '-i', file]],
    ['end', ['-sseof', `-${seconds}`, '-i', file]]
  ] as const) {
    const out = await run(ffmpeg, ['-v', 'error', '-nostdin', ...args, '-f', 'null', '-'], 60_000)
    const err = out.stderr.trim()
    if (out.code !== 0 || err) return `Can't decode the ${where} of ${path.basename(file)}${err ? `: ${err.split('\n')[0].slice(0, 200)}` : ''}`
  }
  return null
}

export interface M4bInput {
  files: string[]
  out: string
  title: string
  authors: string[]
  narrator?: string
  year?: string
  chapters: { title: string; durationSec: number }[]
  bitrate?: string
  /** More tags to write, over the ones made from the fields above. */
  tags?: Record<string, string>
  /** A JPEG or PNG to put in the file as its cover. */
  cover?: string
  /** Keep the sound exactly as it is. Only for files that all hold the same kind of AAC (see sameAac). */
  copy?: boolean
}

interface AudioStream {
  codec: string
  profile: string
  rate: number
  channels: number
  /** Bits a second, when the file says. */
  bitrate?: number
}

/** How a file's sound is stored, or null when it can't be read. */
export async function audioStream(file: string): Promise<AudioStream | null> {
  const ffprobe = tool('ffprobe')
  if (!ffprobe) return null
  const out = await run(ffprobe, ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name,profile,sample_rate,channels,bit_rate:format=bit_rate', '-of', 'json', file], 30_000)
  if (out.code !== 0) return null
  const j = JSON.parse(out.stdout || '{}') as { streams?: { codec_name?: string; profile?: string; sample_rate?: string; channels?: number; bit_rate?: string }[]; format?: { bit_rate?: string } }
  const s = j.streams?.[0]
  if (!s?.codec_name) return null
  const bitrate = Number(s.bit_rate ?? j.format?.bit_rate)
  return { codec: s.codec_name, profile: s.profile ?? '', rate: Number(s.sample_rate), channels: s.channels ?? 0, bitrate: bitrate > 0 ? bitrate : undefined }
}

/** Whether files can be joined without touching their sound: MP4 files holding the same kind of AAC. */
export function sameAac(files: string[], streams: (AudioStream | null)[]): boolean {
  const first = streams[0]
  if (!first || first.codec !== 'aac') return false
  return files.every((f) => /\.(m4a|m4b|mp4)$/i.test(f)) && streams.every((s) => !!s && s.codec === 'aac' && s.profile === first.profile && s.rate === first.rate && s.channels === first.channels)
}

/** A bit rate that keeps the quality the files have: the highest among them, within what speech needs. */
export function matchingBitrate(streams: (AudioStream | null)[]): string {
  const rates = streams.flatMap((s) => (s?.bitrate ? [s.bitrate] : []))
  if (!rates.length) return '64k'
  const steps = [32, 48, 64, 96, 128, 160, 192]
  // A few per cent of slack: a "64k" file measures a little over 64 000.
  const kbps = Math.max(...rates) / 1000 / 1.05
  return `${steps.find((s) => s >= kbps) ?? 192}k`
}

/** Joins audio files into one M4B with a chapter per file and the book's tags. */
export async function toM4b(input: M4bInput) {
  const ffmpeg = tool('ffmpeg')
  if (!ffmpeg) throw new Error('ffmpeg is not installed')
  const work = mkdtempSync(path.join(os.tmpdir(), 'bnx-m4b-'))
  try {
    const list = path.join(work, 'files.txt')
    writeFileSync(list, input.files.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n'))
    const esc = (s: string) => s.replace(/([=;#\\\n])/g, '\\$1')
    let meta = `;FFMETADATA1\ntitle=${esc(input.title)}\nalbum=${esc(input.title)}\nartist=${esc(input.authors.join(', '))}\nalbum_artist=${esc(input.authors.join(', '))}\ngenre=Audiobook\n`
    if (input.narrator) meta += `composer=${esc(input.narrator)}\n`
    if (input.year) meta += `date=${esc(input.year)}\n`
    // A name given twice keeps its last value, so these win.
    for (const [k, v] of Object.entries(input.tags ?? {})) if (v) meta += `${k}=${esc(v)}\n`
    let start = 0
    for (const c of input.chapters) {
      const end = start + Math.round(c.durationSec * 1000)
      meta += `\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=${start}\nEND=${end}\ntitle=${esc(c.title)}\n`
      start = end
    }
    const metaFile = path.join(work, 'meta.txt')
    writeFileSync(metaFile, meta)
    const out = await run(
      ffmpeg,
      [
        ...['-v', 'error', '-nostdin', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-i', metaFile],
        ...(input.cover ? ['-i', input.cover] : []),
        ...['-map', '0:a:0', ...(input.cover ? ['-map', '2:v:0', '-c:v', 'copy', '-disposition:v:0', 'attached_pic'] : [])],
        ...['-map_metadata', '1', '-map_chapters', '1', ...(input.copy ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', input.bitrate ?? '64k'])],
        ...['-movflags', '+faststart', '-f', 'mp4', input.out]
      ],
      6 * 60 * 60_000
    )
    if (out.code !== 0) throw new Error(`ffmpeg could not make the M4B: ${out.stderr.trim().split('\n')[0]}`)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

/** The package document of an EPUB, or null when it can't be read. */
export function epubMetadata(file: string): OpfData | null {
  try {
    const zip = unzipSync(readFileSync(file), { filter: (f) => f.name === 'META-INF/container.xml' || f.name.endsWith('.opf') })
    const container = zip['META-INF/container.xml'] ? Buffer.from(zip['META-INF/container.xml']).toString('utf8') : ''
    const rootPath = /full-path="([^"]+)"/.exec(container)?.[1]
    const opf = rootPath && zip[rootPath] ? zip[rootPath] : Object.entries(zip).find(([n]) => n.endsWith('.opf'))?.[1]
    return opf ? parseOpf(Buffer.from(opf).toString('utf8')) : null
  } catch {
    return null
  }
}

/** Number of images in a CBZ, or null when it isn't a readable zip. */
export function cbzImageCount(file: string): number | null {
  try {
    const names: string[] = []
    unzipSync(readFileSync(file), {
      filter: (f) => {
        names.push(f.name)
        return false
      }
    })
    return names.filter((n) => /\.(jpe?g|png|webp|gif|avif|jxl)$/i.test(n)).length
  } catch {
    return null
  }
}
