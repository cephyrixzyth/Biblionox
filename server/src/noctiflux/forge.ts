import { spawn } from 'node:child_process'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { Sequelize } from 'sequelize'
import { tool } from '../acquisition/media.js'
import { tracksOf } from '../audio/tools.js'
import type { JobQueue } from '../jobs/queue.js'
import { Edition, File, NoctifluxRun } from '../model/index.js'
import { indexFile } from '../search/indexer.js'
import type { Section } from '../search/text.js'
import { FORGE_TASKS, ForgeClient, forgeBusy, forgeDone, type FetchLike } from './client.js'
import { dataDir, forge, loadSettings, type NoctifluxSettings } from './config.js'
import { NOCTIFLUX_FORGE_JOB, patiently, sleep, stagingFor } from './runs.js'
import { swapIn } from './swap.js'

/** Where transcripts are kept, one SRT per audio file. */
export const transcriptsDir = () => process.env.NOCTIFLUX_TRANSCRIPTS_DIR || path.join(dataDir(), 'transcripts')
export const transcriptPath = (fileId: string) => {
  if (!/^[0-9a-f-]{36}$/i.test(fileId)) throw new Error('Invalid file')
  return path.join(transcriptsDir(), `${fileId}.srt`)
}

interface Cue {
  start: number
  text: string
}

const toSeconds = (t: string) => {
  const m = /(\d+):(\d+):(\d+)[,.](\d+)/.exec(t)
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(`0.${m[4]}`) : 0
}

export function parseSrt(srt: string): Cue[] {
  const out: Cue[] = []
  for (const block of srt.replace(/\r/g, '').split(/\n\s*\n/)) {
    const lines = block.trim().split('\n')
    const timing = lines.findIndex((l) => l.includes('-->'))
    if (timing < 0) continue
    const text = lines
      .slice(timing + 1)
      .join(' ')
      .replace(/<[^>]+>/g, '')
      .trim()
    if (text) out.push({ start: toSeconds(lines[timing].split('-->')[0]), text })
  }
  return out
}

const clock = (sec: number) => {
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = Math.floor(sec % 60)
  return `${h ? `${h}:` : ''}${String(m).padStart(h ? 2 : 1, '0')}:${String(s).padStart(2, '0')}`
}

/**
 * Groups cues into searchable sections of about a minute. Each section's href is "t=<seconds>",
 * and its heading the time it starts, so a search hit can say where in the audio it is.
 */
export function transcriptSections(cues: Cue[], offsetSec = 0, everySec = 60): Section[] {
  const out: Section[] = []
  let cur: { start: number; text: string[] } | null = null
  for (const c of cues) {
    if (!cur || c.start - cur.start >= everySec) {
      if (cur) out.push({ href: `t=${Math.floor(offsetSec + cur.start)}`, chapter: clock(offsetSec + cur.start), text: cur.text.join(' ') })
      cur = { start: c.start, text: [] }
    }
    cur.text.push(c.text)
  }
  if (cur) out.push({ href: `t=${Math.floor(offsetSec + cur.start)}`, chapter: clock(offsetSec + cur.start), text: cur.text.join(' ') })
  return out
}

/** Sends one file to Forge, waits for the task and returns its result. */
async function forgeTask(client: ForgeClient, file: string, task: string, payload: Record<string, unknown>, signal: AbortSignal, pollMs: number, onProgress?: (f: number) => Promise<void>) {
  const upload = await client.upload(file, path.basename(file))
  const id = await client.submit(task, { fileGuid: upload, ...payload }, `Biblionox: ${path.basename(file)}`)
  for (;;) {
    if (signal.aborted) {
      if (signal.reason === 'cancel') await client.cancel(id)
      throw new Error('Stopped')
    }
    const st = await patiently(() => client.task(id), signal, pollMs)
    if (forgeDone(st.status)) return st.result ?? {}
    if (!forgeBusy(st.status)) throw new Error(st.error ?? `Forge couldn't finish the task (${st.status})`)
    if (st.progress != null) await onProgress?.(st.progress)
    await sleep(pollMs, signal)
  }
}

function srtFrom(result: Record<string, unknown>): string | null {
  const tracks = result.tracks
  if (Array.isArray(tracks) && tracks.length) {
    const t = tracks[0] as Record<string, unknown>
    const content = t.content ?? t.Content
    if (typeof content === 'string') return content
  }
  for (const k of ['srtcontent', 'translatedsrt', 'syncedsubtitle', 'text']) if (typeof result[k] === 'string') return result[k] as string
  return null
}

const CODEC: Record<string, string> = {
  '.mp3': 'libmp3lame',
  '.m4b': 'aac',
  '.m4a': 'aac',
  '.aac': 'aac',
  '.ogg': 'libvorbis',
  '.oga': 'libvorbis',
  '.opus': 'libopus',
  '.flac': 'flac'
}
// Used when the file doesn't say how it was encoded.
const USUAL: Record<string, string[]> = { libmp3lame: ['-q:a', '4'], aac: ['-b:a', '96k'], libvorbis: ['-q:a', '4'], libopus: ['-b:a', '64k'], flac: [] }
// Below and above these an encoder refuses or gains nothing.
const RANGE: Record<string, [number, number]> = { libmp3lame: [32, 320], aac: [32, 320], libvorbis: [48, 320], libopus: [16, 256] }

export interface AudioShape {
  /** Bits a second of the audio itself. */
  bitRate?: number
  sampleRate?: number
}

/**
 * How to write the file again: the same kind of audio at the size it had, so a small spoken-word
 * file doesn't grow and a fine one doesn't lose quality. The sample rate is kept too, as the
 * loudness filter may raise it.
 */
export function encoderFor(ext: string, shape: AudioShape = {}): string[] {
  const codec = CODEC[ext] ?? 'aac'
  const range = RANGE[codec]
  const kbps = range && shape.bitRate && shape.bitRate > 0 ? Math.min(range[1], Math.max(range[0], Math.round(shape.bitRate / 1000))) : null
  return ['-c:a', codec, ...(kbps ? ['-b:a', `${kbps}k`] : USUAL[codec]), ...(shape.sampleRate && shape.sampleRate > 0 ? ['-ar', String(shape.sampleRate)] : [])]
}

/** What ffprobe says about a file's audio; nothing when it can't tell (the usual settings are used then). */
function audioShape(file: string, signal: AbortSignal): Promise<AudioShape> {
  const cmd = tool('ffprobe')
  if (!cmd) return Promise.resolve({})
  return new Promise((resolve) => {
    const child = spawn(cmd, ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=bit_rate,sample_rate:format=bit_rate', '-of', 'json', file], { stdio: ['ignore', 'pipe', 'ignore'] })
    let out = ''
    child.stdout.on('data', (d) => (out += d))
    const stop = () => child.kill('SIGKILL')
    signal.addEventListener('abort', stop, { once: true })
    child.on('error', () => resolve({}))
    child.on('close', () => {
      signal.removeEventListener('abort', stop)
      try {
        const info = JSON.parse(out) as { streams?: { bit_rate?: string; sample_rate?: string }[]; format?: { bit_rate?: string } }
        const stream = info.streams?.[0]
        // Some containers only give the rate of the whole file; with a cover inside that reads a little high.
        resolve({ bitRate: Number(stream?.bit_rate) || Number(info.format?.bit_rate) || undefined, sampleRate: Number(stream?.sample_rate) || undefined })
      } catch {
        resolve({})
      }
    })
  })
}

/** The loudnorm filter Forge measured, or one built from its measurements. */
export function loudnormFilter(result: Record<string, unknown>, target: number): string {
  if (typeof result.filter === 'string' && result.filter.startsWith('loudnorm=')) return result.filter
  const n = (k: string) => {
    const v = Number(result[k])
    if (!Number.isFinite(v)) throw new Error('Forge returned no loudness measurements')
    return v
  }
  return `loudnorm=I=${target}:TP=-1.5:LRA=11:measured_I=${n('input_i')}:measured_TP=${n('input_tp')}:measured_LRA=${n('input_lra')}:measured_thresh=${n('input_thresh')}:offset=${n('target_offset')}:linear=true`
}

function ffmpeg(args: string[], signal: AbortSignal) {
  const cmd = tool('ffmpeg')
  if (!cmd) throw new Error('ffmpeg is not installed on the Biblionox server')
  return new Promise<void>((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    child.stderr.on('data', (d) => (err = (err + d).slice(-2000)))
    const stop = () => child.kill('SIGKILL')
    signal.addEventListener('abort', stop, { once: true })
    child.on('error', reject)
    child.on('close', (code) => {
      signal.removeEventListener('abort', stop)
      if (code === 0) resolve()
      else reject(new Error(`ffmpeg failed: ${err.trim().split('\n').pop() ?? code}`))
    })
  })
}

/** Applies Forge's measured loudness to a file, keeping its chapters, tags and cover. */
async function applyLoudness(source: string, filter: string, out: string, signal: AbortSignal) {
  const ext = path.extname(source).toLowerCase()
  const enc = encoderFor(ext, await audioShape(source, signal))
  await ffmpeg(['-nostdin', '-v', 'error', '-y', '-i', source, '-map', '0:a:0', '-map', '0:v?', '-c:v', 'copy', '-map_metadata', '0', '-map_chapters', '0', '-af', filter, ...enc, ...(ext === '.m4b' || ext === '.m4a' ? ['-movflags', '+faststart'] : []), out], signal)
}

interface ForgeState extends Record<string, unknown> {
  done?: string[]
}

/** "noctiflux.forge": transcripts, the spoken language or even loudness for an audiobook copy. */
export function defineNoctifluxForgeJob(queue: JobQueue, sequelize: Sequelize, options: { fetch?: FetchLike } = {}) {
  queue.define<{ runId: string }, ForgeState>(NOCTIFLUX_FORGE_JOB, {
    maxAttempts: 1,
    stages: [
      {
        name: 'forge',
        async run(ctx) {
          const run = await NoctifluxRun.findByPk(ctx.payload.runId)
          if (!run || run.get('status') === 'cancelled') return
          const s: NoctifluxSettings = await loadSettings()
          const end = async (fields: Record<string, unknown>) => run.update({ ...fields, finishedAt: new Date() })
          try {
            const client = forge(s, options.fetch)
            const { holding, tracks } = await tracksOf(run.get('holdingId') as string)
            if (!tracks.length) throw new Error('This copy has no audio files')
            await run.update({ status: 'waiting' })
            const action = run.get('action') as string
            const pollMs = s.pollSec * 1000
            const done = new Set(ctx.state.done ?? [])
            const step = (i: number) => (f: number) => run.update({ progress: (i + f) / tracks.length }).then(() => ctx.progress((i + f) / tracks.length))

            if (action === 'language') {
              const result = await forgeTask(client, tracks[0].file.get('path') as string, FORGE_TASKS.language, {}, ctx.signal, pollMs)
              const code = String(result.detectedlanguagecode ?? result.languagecode ?? result.language ?? '')
              if (!code) throw new Error('Forge found no speech it could place')
              const edition = await Edition.findByPk(holding.get('editionId') as string)
              const had = edition?.get('language') as string | null
              if (edition && !had) await edition.update({ language: code })
              await end({ status: 'done', progress: 1, summary: had && had !== code ? `Spoken language: ${code} (the book says ${had}; left as it was)` : `Spoken language: ${code}` })
              return
            }

            if (action === 'transcript') {
              await mkdir(transcriptsDir(), { recursive: true })
              let cues = 0
              for (const [i, tr] of tracks.entries()) {
                const id = tr.file.get('id') as string
                if (done.has(id)) continue
                const payload: Record<string, unknown> = { fullSubtitles: true, forceSubtitles: false }
                if (s.transcriptLanguage) payload.translateLanguage = s.transcriptLanguage
                const result = await forgeTask(client, tr.file.get('path') as string, FORGE_TASKS.transcript, payload, ctx.signal, pollMs, step(i))
                const srt = srtFrom(result)
                if (!srt) throw new Error('Forge returned no transcript')
                await writeFile(transcriptPath(id), srt)
                const parsed = parseSrt(srt)
                cues += parsed.length
                // Search finds words in the audiobook; the time is where in this file they are said.
                await indexFile(sequelize, tr.file, { sections: transcriptSections(parsed) })
                done.add(id)
                ctx.state.done = [...done]
              }
              await end({ status: 'done', progress: 1, summary: `Transcribed ${tracks.length} file${tracks.length === 1 ? '' : 's'} (${cues} lines)` })
              return
            }

            if (action === 'loudness') {
              const dir = stagingFor(s, run.get('id') as string)
              await mkdir(dir, { recursive: true })
              let before = 0
              let after = 0
              let originalsDir: string | null = null
              for (const [i, tr] of tracks.entries()) {
                const id = tr.file.get('id') as string
                const src = tr.file.get('path') as string
                if (done.has(id) || !existsSync(src)) continue
                const result = await forgeTask(client, src, FORGE_TASKS.loudness, { targetLoudness: s.loudnessTarget, loudnessRange: 11, truePeakMax: -1.5 }, ctx.signal, pollMs, step(i))
                const out = path.join(dir, path.basename(src))
                await applyLoudness(src, loudnormFilter(result, s.loudnessTarget), out, ctx.signal)
                before += (await stat(src)).size
                // One originals folder for the whole book, and the old file only moves once the new one is beside it.
                originalsDir = (await swapIn(src, out, src, s.keepOriginals, originalsDir)) ?? originalsDir
                const info = await stat(src)
                after += info.size
                const f = await File.findByPk(id)
                await f?.update({ size: info.size, mtime: info.mtime, contentHash: null })
                done.add(id)
                ctx.state.done = [...done]
              }
              await rm(dir, { recursive: true, force: true })
              await end({ status: 'done', progress: 1, originalsDir, originalSize: before || run.get('originalSize'), finalSize: after || null, summary: `Evened out the volume of ${tracks.length} file${tracks.length === 1 ? '' : 's'} to ${s.loudnessTarget} LUFS` })
              return
            }
            throw new Error(`Unknown Forge action ${action}`)
          } catch (err) {
            // A half-made file in the staging folder is of no use to a later run.
            if (!ctx.signal.aborted || ctx.signal.reason === 'cancel') await rm(stagingFor(s, run.get('id') as string), { recursive: true, force: true }).catch(() => undefined)
            if (ctx.signal.aborted && ctx.signal.reason === 'cancel') await end({ status: 'cancelled' })
            else if (!ctx.signal.aborted) await end({ status: 'failed', error: String((err as Error).message).slice(0, 2000) })
            throw err
          }
        }
      }
    ]
  })
}

/** The transcript of one audio file, if Forge made one. */
export async function readTranscript(fileId: string): Promise<string | null> {
  const p = transcriptPath(fileId)
  return existsSync(p) ? readFile(p, 'utf8') : null
}
