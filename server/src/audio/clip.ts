import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { tool } from '../acquisition/media.js'
import type { Track } from './tools.js'

/** The longest clip, in seconds: a passage to keep or show someone, not the book. */
export const MAX_CLIP = 300

const bad = (message: string) => Object.assign(new Error(message), { name: 'BadInput' })
const round = (n: number) => Math.round(n * 100) / 100

/** What ffmpeg is told to cut a stretch of a book, in book time, into one MP3. */
export function clipArgs(tracks: Track[], from: number, to: number, out: string): string[] {
  if (!(from >= 0) || !(to > from)) throw bad('A clip ends after it starts')
  if (to - from > MAX_CLIP) throw bad('A clip is five minutes at most')
  const parts = tracks.flatMap((t) => {
    // A single file whose length isn't known yet is taken to reach far enough.
    const end = t.start + (t.duration || (tracks.length === 1 ? Infinity : 0))
    const a = Math.max(from, t.start)
    const b = Math.min(to, end)
    return b > a ? [{ file: t.file.get('path') as string, at: round(a - t.start), length: round(b - a) }] : []
  })
  if (!parts.length) throw bad('That is after the end of the book')
  return [
    ...['-v', 'error', '-nostdin', '-y'],
    ...parts.flatMap((p) => ['-ss', String(p.at), '-t', String(p.length), '-i', p.file]),
    ...(parts.length > 1 ? ['-filter_complex', `${parts.map((_, i) => `[${i}:a:0]aformat=sample_rates=44100:channel_layouts=stereo[a${i}]`).join(';')};${parts.map((_, i) => `[a${i}]`).join('')}concat=n=${parts.length}:v=0:a=1[out]`, '-map', '[out]'] : ['-map', '0:a:0']),
    ...['-map_metadata', '-1', '-map_chapters', '-1', '-c:a', 'libmp3lame', '-b:a', '128k', out]
  ]
}

/** Cuts a clip into a file of its own and hands it over; the file is gone afterwards. */
export async function withClip<T>(tracks: Track[], from: number, to: number, use: (file: string) => Promise<T>): Promise<T> {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'bnx-clip-'))
  try {
    const out = path.join(folder, 'clip.mp3')
    const args = clipArgs(tracks, from, to, out)
    const ffmpeg = tool('ffmpeg')
    if (!ffmpeg) throw bad('ffmpeg is not installed on the server')
    await new Promise<void>((resolve, reject) => {
      const child = spawn(ffmpeg, args, { stdio: 'ignore', timeout: 60_000, killSignal: 'SIGKILL' })
      child.on('error', reject)
      child.on('close', (code) => (code === 0 ? resolve() : reject(bad('The clip could not be cut from this file'))))
    })
    return await use(out)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}
