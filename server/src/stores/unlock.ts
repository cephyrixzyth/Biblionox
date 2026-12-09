import { spawn } from 'node:child_process'
import { createDecipheriv } from 'node:crypto'
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Unlock } from '@biblionox/sdk'
import { unzipSync, zipSync, type Zippable } from 'fflate'
import { decodeEdges, epubMetadata, tool } from '../acquisition/media.js'

export interface Chapter {
  title: string
  startMs: number
  lengthMs: number
}

export interface AudioTags {
  title: string
  authors: string[]
  narrators: string[]
  year?: string
  series?: string
  position?: string
  asin?: string
}

function run(cmd: string, args: string[], timeoutMs: number): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-20_000)))
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    child.on('error', reject)
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code: code ?? 1, stderr })
    })
  })
}

const esc = (s: string) => s.replace(/([=;#\\\n])/g, '\\$1')

/** An ffmpeg metadata file with the book's tags and, when given, the store's chapter names. */
export function metadataFile(tags: AudioTags, chapters: Chapter[] = []) {
  let meta = `;FFMETADATA1\ntitle=${esc(tags.title)}\nalbum=${esc(tags.title)}\nartist=${esc(tags.authors.join(', '))}\nalbum_artist=${esc(tags.authors.join(', '))}\ngenre=Audiobook\n`
  if (tags.narrators.length) meta += `composer=${esc(tags.narrators.join(', '))}\n`
  if (tags.year) meta += `date=${esc(tags.year)}\n`
  if (tags.series) meta += `grouping=${esc(tags.series)}${tags.position ? esc(` #${tags.position}`) : ''}\n`
  if (tags.asin) meta += `asin=${esc(tags.asin)}\n`
  for (const c of chapters) {
    meta += `\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=${Math.round(c.startMs)}\nEND=${Math.round(c.startMs + c.lengthMs)}\ntitle=${esc(c.title)}\n`
  }
  return meta
}

/** The ffmpeg options that open a protected file. Keys only ever go to ffmpeg, never to a log. */
export function unlockArgs(unlock: Unlock): string[] {
  if (unlock.kind === 'aaxc') {
    if (!/^[0-9a-f]{32}$/i.test(unlock.key) || !/^[0-9a-f]{32}$/i.test(unlock.iv)) throw new Error('The licence key has an unexpected form')
    return ['-audible_key', unlock.key, '-audible_iv', unlock.iv]
  }
  if (unlock.kind === 'aax') {
    if (!/^[0-9a-f]{8}$/i.test(unlock.activationBytes)) throw new Error('The activation bytes have an unexpected form')
    return ['-activation_bytes', unlock.activationBytes]
  }
  return []
}

/**
 * Turns the downloaded audio into the library copy: one M4B (no re-encode) or one MP3, with tags
 * and chapters. Several parts are joined in order. The result is decoded at both ends, which also
 * catches a wrong key.
 */
export async function finishAudio(input: { parts: string[]; unlock: Unlock; out: string; format: 'm4b' | 'mp3'; tags: AudioTags; chapters?: Chapter[]; workDir: string; bitrate?: string }) {
  const ffmpeg = tool('ffmpeg')
  if (!ffmpeg) throw new Error('ffmpeg is not installed, so audiobooks can’t be prepared')
  if (input.unlock.kind === 'unsupported') throw new Error(input.unlock.reason)
  const metaPath = path.join(input.workDir, 'meta.txt')
  writeFileSync(metaPath, metadataFile(input.tags, input.chapters))
  // AAC sources go into the M4B as they are; anything else (MP3 tracks) is encoded once.
  const aacSource = input.parts.every((p) => /\.(aaxc?|m4[ab]|mp4)$/i.test(p))
  const codec =
    input.format === 'mp3'
      ? ['-c:a', 'libmp3lame', '-q:a', '2', '-f', 'mp3']
      : [...(aacSource ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', input.bitrate ?? '64k']), '-movflags', '+faststart', '-f', 'mp4']
  // Several parts (tracks) are joined; their own chapter marks are kept unless the store sent names.
  let source: string[]
  if (input.parts.length === 1) source = [...unlockArgs(input.unlock), '-i', input.parts[0]]
  else {
    const list = path.join(input.workDir, 'parts.txt')
    writeFileSync(list, input.parts.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n'))
    source = [...unlockArgs(input.unlock), '-f', 'concat', '-safe', '0', '-i', list]
  }
  const chapterMap = input.chapters?.length ? ['-map_chapters', '1'] : ['-map_chapters', '0']
  const attempt = async (withCover: boolean) => {
    rmSync(input.out, { force: true })
    const maps = withCover && input.format === 'm4b' ? ['-map', '0:a', '-map', '0:v?', '-c:v', 'copy', '-disposition:v', 'attached_pic'] : ['-map', '0:a']
    return run(ffmpeg, ['-v', 'error', '-nostdin', '-y', ...source, '-i', metaPath, ...maps, '-map_metadata', '1', ...chapterMap, ...codec, input.out], 6 * 3_600_000)
  }
  let res = await attempt(true)
  // Some files carry a cover the MP4 muxer won't take; the book matters more than the picture.
  if (res.code !== 0) res = await attempt(false)
  if (res.code !== 0 || !existsSync(input.out)) throw new Error(`ffmpeg could not prepare the audiobook: ${res.stderr.trim().split('\n').pop()?.slice(0, 200) ?? 'no detail'}`)
  const problem = await decodeEdges(input.out)
  if (problem) throw new Error(`The prepared file does not play cleanly (${problem}). The key may be wrong for this file.`)
}

/** Removes Kobo's per-file encryption from an EPUB. `keys` are the unwrapped AES keys by entry name. */
export function unlockEpub(file: string, keys: Record<string, string>, out: string) {
  const entries = unzipSync(readFileSync(file))
  const result: Zippable = {}
  const names = Object.keys(entries)
  // The mimetype entry goes first and uncompressed, as EPUB requires.
  if (entries.mimetype) result.mimetype = [entries.mimetype, { level: 0 }]
  for (const name of names) {
    if (name === 'mimetype') continue
    let data = entries[name]
    const k = keys[name]
    if (k) {
      const d = createDecipheriv('aes-128-ecb', Buffer.from(k, 'base64'), null)
      d.setAutoPadding(true)
      try {
        data = Buffer.concat([d.update(data), d.final()])
      } catch {
        throw new Error(`Could not decrypt ${name} in the book; the key does not fit`)
      }
    }
    result[name] = data
  }
  writeFileSync(out, zipSync(result))
  if (!epubMetadata(out)) throw new Error('The book did not come out as a readable EPUB')
}

/** Prepares an ebook: removes the protection when the plan says how, and checks it opens. */
export function finishEbook(input: { file: string; unlock: Unlock; out: string }) {
  if (input.unlock.kind === 'unsupported') throw new Error(input.unlock.reason)
  if (input.unlock.kind === 'kdrm') return unlockEpub(input.file, input.unlock.keys, input.out)
  if (input.unlock.kind !== 'none') throw new Error(`This kind of protection (${input.unlock.kind}) is not used for ebooks`)
  copyFileSync(input.file, input.out)
  if (!epubMetadata(input.out)) throw new Error('The downloaded file is not a readable EPUB')
}
