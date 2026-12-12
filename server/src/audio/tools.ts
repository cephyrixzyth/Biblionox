import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Sequelize } from 'sequelize'
import { tool, toM4b } from '../acquisition/media.js'
import { safeSegment } from '../housekeeping/template.js'
import { pathHash } from '../library/paths.js'
import { Edition, File, Holding, Work } from '../model/index.js'

export interface Chapter {
  title: string
  start: number
  end: number
}

/** A chapter as the editor sends it: where it starts in the whole book. */
export interface ChapterMark {
  title: string
  start: number
}

const AUDIO_EXT = /\.(mp3|m4a|m4b|aac|ogg|oga|opus|flac|wav|wma)$/i
export const isAudio = (f: File) => /^audio\//.test((f.get('mime') as string) ?? '') || AUDIO_EXT.test(f.get('path') as string)

/** Folder kept next to the book for files an audio tool replaced. Scans skip dot-folders. */
export const ORIGINALS_DIR = '.biblionox-originals'

function run(cmd: string, args: string[], signal?: AbortSignal, timeoutMs = 6 * 60 * 60_000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => (stdout += d))
    // silencedetect reports on stderr; keep all of it (a line per silence).
    child.stderr.on('data', (d) => (stderr += d))
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    const abort = () => child.kill('SIGKILL')
    signal?.addEventListener('abort', abort)
    child.on('error', reject)
    child.on('close', (code) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      resolve({ code: code ?? 1, stdout, stderr })
    })
  })
}

function need(name: 'ffmpeg' | 'ffprobe') {
  const t = tool(name)
  if (!t) throw new Error(`${name} is not installed on the server`)
  return t
}

/** Length and embedded chapters of one audio file. */
export async function probeAudio(file: string): Promise<{ durationSec: number | null; chapters: Chapter[] }> {
  const out = await run(need('ffprobe'), ['-v', 'error', '-show_entries', 'format=duration:chapter=start_time,end_time:chapter_tags=title', '-show_chapters', '-of', 'json', file], undefined, 60_000)
  if (out.code !== 0) throw new Error(`Can't read ${path.basename(file)}: ${out.stderr.trim().split('\n')[0]}`)
  const j = JSON.parse(out.stdout || '{}') as { format?: { duration?: string }; chapters?: { start_time?: string; end_time?: string; tags?: { title?: string } }[] }
  const durationSec = j.format?.duration ? Number(j.format.duration) : null
  const chapters = (j.chapters ?? []).map((c, i) => ({ title: c.tags?.title?.trim() || `Chapter ${i + 1}`, start: Number(c.start_time ?? 0), end: Number(c.end_time ?? 0) }))
  return { durationSec, chapters }
}

/** Quiet stretches in a file, from ffmpeg's silencedetect. */
export async function detectSilences(file: string, opts: { noiseDb?: number; minSec?: number; signal?: AbortSignal } = {}): Promise<{ start: number; end: number }[]> {
  const noise = Math.max(-90, Math.min(-10, opts.noiseDb ?? -35))
  const min = Math.max(0.2, Math.min(10, opts.minSec ?? 1.5))
  const out = await run(need('ffmpeg'), ['-v', 'info', '-nostdin', '-i', file, '-vn', '-af', `silencedetect=noise=${noise}dB:d=${min}`, '-f', 'null', '-'], opts.signal)
  if (opts.signal?.aborted) throw new Error('Stopped')
  if (out.code !== 0) throw new Error(`ffmpeg could not read ${path.basename(file)}`)
  const found: { start: number; end: number }[] = []
  let open: number | null = null
  for (const line of out.stderr.split('\n')) {
    const s = /silence_start: (-?[\d.]+)/.exec(line)
    if (s) open = Math.max(0, Number(s[1]))
    const e = /silence_end: ([\d.]+)/.exec(line)
    if (e && open !== null) {
      found.push({ start: open, end: Number(e[1]) })
      open = null
    }
  }
  return found
}

/**
 * Chapter starts from quiet stretches: a chapter begins in the middle of a silence, as long as the
 * chapter before it is at least minChapterSec long. Longer silences win when two are close.
 */
export function chaptersFromSilences(silences: { start: number; end: number }[], durationSec: number, minChapterSec = 300): ChapterMark[] {
  // Each mark remembers how long its pause was (the first, at 0, has none).
  const marks: { start: number; pause: number }[] = [{ start: 0, pause: Infinity }]
  for (const s of silences.slice().sort((a, b) => a.start - b.start)) {
    const at = (s.start + s.end) / 2
    const pause = s.end - s.start
    if (durationSec - at < minChapterSec / 2) break
    const last = marks[marks.length - 1]
    if (at - last.start >= minChapterSec) marks.push({ start: at, pause })
    else if (marks.length > 1 && pause > last.pause && at - marks[marks.length - 2].start >= minChapterSec) {
      // A longer pause close after the chosen one is the likelier chapter break.
      last.start = at
      last.pause = pause
    }
  }
  return marks.map((m, i) => ({ title: `Chapter ${i + 1}`, start: Math.round(m.start * 1000) / 1000 }))
}

export interface Track {
  file: File
  start: number
  duration: number
}

/** A holding's audio files, laid end to end. */
export async function tracksOf(holdingId: string) {
  const holding = await Holding.findByPk(holdingId, { include: [{ model: File, as: 'files' }, { model: Edition, as: 'edition', include: [{ model: Work, as: 'work' }] }] })
  if (!holding) throw new Error('Copy not found')
  const files = ((holding.get('files') as File[]) ?? []).filter(isAudio).sort((a, b) => ((a.get('trackIndex') as number) ?? 0) - ((b.get('trackIndex') as number) ?? 0))
  let t = 0
  const tracks: Track[] = files.map((file) => {
    const duration = Number(file.get('durationSec') ?? 0)
    const track = { file, start: t, duration }
    t += duration
    return track
  })
  return { holding, tracks, duration: t }
}

/** The book's chapters across all its files, in book time. */
export function bookChapters(tracks: Track[]): Chapter[] {
  const out: Chapter[] = []
  for (const tr of tracks) {
    const own = (tr.file.get('chapters') as Chapter[] | null) ?? []
    if (own.length) {
      for (const c of own) {
        // A chapter that runs on from the previous file is one chapter, not two.
        const last = out[out.length - 1]
        if (last && c.start < 0.5 && last.title === c.title && Math.abs(last.end - tr.start) < 0.5) last.end = tr.start + c.end
        else out.push({ title: c.title, start: tr.start + c.start, end: tr.start + c.end })
      }
    } else out.push({ title: path.basename(tr.file.get('path') as string).replace(/\.[^.]+$/, ''), start: tr.start, end: tr.start + tr.duration })
  }
  return out
}

/** Checks chapter marks from the editor and gives each an end. */
export function cleanMarks(input: unknown, duration: number): Chapter[] {
  if (!Array.isArray(input) || !input.length) throw new Error('Give at least one chapter')
  if (input.length > 2000) throw new Error('Too many chapters')
  const marks = input.map((m, i) => {
    const o = (m ?? {}) as { title?: unknown; start?: unknown }
    const start = Number(o.start)
    if (!Number.isFinite(start) || start < 0) throw new Error(`Chapter ${i + 1} needs a start time`)
    if (duration && start >= duration) throw new Error(`Chapter ${i + 1} starts after the end of the book`)
    const title = typeof o.title === 'string' && o.title.trim() ? o.title.trim().slice(0, 500) : `Chapter ${i + 1}`
    return { title, start }
  })
  marks.sort((a, b) => a.start - b.start)
  marks[0].start = 0
  for (let i = 1; i < marks.length; i++) if (marks[i].start - marks[i - 1].start < 1) throw new Error(`"${marks[i].title}" starts less than a second after the chapter before it`)
  return marks.map((m, i) => ({ title: m.title, start: m.start, end: marks[i + 1]?.start ?? duration }))
}

/** Splits book chapters over the files: each file gets the parts that fall inside it, in its own time. */
export function chaptersPerFile(chapters: Chapter[], tracks: Track[]): Chapter[][] {
  return tracks.map((tr) => {
    const end = tr.start + tr.duration
    return chapters
      .filter((c) => c.start < end - 0.001 && c.end > tr.start + 0.001)
      .map((c) => ({ title: c.title, start: Math.max(0, c.start - tr.start), end: Math.min(tr.duration, c.end - tr.start) }))
  })
}

const esc = (s: string) => s.replace(/([=;#\\\n])/g, '\\$1')

function metadataText(chapters: Chapter[]) {
  let meta = ';FFMETADATA1\n'
  for (const c of chapters) meta += `\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=${Math.round(c.start * 1000)}\nEND=${Math.round(c.end * 1000)}\ntitle=${esc(c.title)}\n`
  return meta
}

function folderOf(holding: Holding, tracks: Track[]) {
  return (holding.get('folder') as string | null) || path.dirname(tracks[0].file.get('path') as string)
}

/** Moves replaced files into the book's originals folder (or deletes them), returning where they went. */
function putAside(files: string[], folder: string, keep: boolean): string | null {
  if (!keep) {
    for (const f of files) rmSync(f, { force: true })
    return null
  }
  const dir = path.join(folder, ORIGINALS_DIR, new Date().toISOString().replace(/[:.]/g, '-'))
  mkdirSync(dir, { recursive: true })
  for (const f of files) renameSync(f, path.join(dir, path.basename(f)))
  return dir
}

const MIME: Record<string, string> = { '.m4b': 'audio/mp4', '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac' }

async function replaceFiles(sequelize: Sequelize, holding: Holding, old: File[], made: { path: string; durationSec: number | null; chapters: Chapter[]; trackIndex: number }[]) {
  await sequelize.transaction(async (transaction) => {
    for (const f of old) await f.destroy({ transaction })
    for (const m of made) {
      await File.create(
        {
          holdingId: holding.get('id'),
          path: m.path,
          pathHash: pathHash(m.path),
          size: statSync(m.path).size,
          mtime: new Date(),
          mime: MIME[path.extname(m.path).toLowerCase()] ?? 'audio/mpeg',
          trackIndex: m.trackIndex,
          durationSec: m.durationSec,
          chapters: m.chapters
        },
        { transaction }
      )
    }
  })
}

/** Reads every audio file's length and chapters into the library. */
export async function probeHolding(holdingId: string, onProgress?: (f: number) => Promise<void>) {
  const { holding, tracks } = await tracksOf(holdingId)
  let total = 0
  for (const [i, tr] of tracks.entries()) {
    const p = tr.file.get('path') as string
    if (!existsSync(p)) continue
    const info = await probeAudio(p)
    tr.file.set('durationSec', info.durationSec)
    tr.file.set('chapters', info.chapters)
    await tr.file.save()
    total += info.durationSec ?? 0
    await onProgress?.((i + 1) / tracks.length)
  }
  const edition = holding.get('edition') as Edition
  if (total > 0 && !edition.get('durationSec')) await edition.update({ durationSec: total })
  return { files: tracks.length, durationSec: total }
}

/** Saves edited chapters into the library, and optionally into a single-file book itself. */
export async function saveChapters(holdingId: string, input: unknown) {
  const { tracks, duration } = await tracksOf(holdingId)
  if (!tracks.length) throw new Error('This copy has no audio files')
  if (!duration) throw new Error('Read the files first: their lengths are not known yet')
  const chapters = cleanMarks(input, duration)
  const per = chaptersPerFile(chapters, tracks)
  for (const [i, tr] of tracks.entries()) {
    tr.file.set('chapters', per[i])
    await tr.file.save()
  }
  return chapters
}

/** Writes a single-file book's chapters from the library into the file. */
export async function writeChaptersToFile(sequelize: Sequelize, holdingId: string, keepOriginal: boolean, signal?: AbortSignal) {
  const { holding, tracks } = await tracksOf(holdingId)
  if (tracks.length !== 1) throw new Error('Chapters can only be written into a book that is one file; merge it first')
  const file = tracks[0].file
  const src = file.get('path') as string
  const ext = path.extname(src).toLowerCase()
  if (!['.m4b', '.m4a', '.mp3'].includes(ext)) throw new Error('Chapters can be written into M4B, M4A and MP3 files')
  const tmp = mkdtempSync(path.join(path.dirname(src), '.bnx-chapters-'))
  try {
    const meta = path.join(tmp, 'meta.txt')
    writeFileSync(meta, metadataText((file.get('chapters') as Chapter[]) ?? []))
    const out = path.join(tmp, path.basename(src))
    const r = await run(need('ffmpeg'), ['-v', 'error', '-nostdin', '-y', '-i', src, '-i', meta, '-map', '0:a', '-map', '0:v?', '-map_metadata', '0', '-map_chapters', '1', '-c', 'copy', ...(ext === '.mp3' ? ['-id3v2_version', '3'] : ['-movflags', '+faststart']), out], signal)
    if (r.code !== 0) throw new Error(`ffmpeg could not write the chapters: ${r.stderr.trim().split('\n')[0]}`)
    const folder = folderOf(holding, tracks)
    const aside = putAside([src], folder, keepOriginal)
    renameSync(out, src)
    const info = await probeAudio(src)
    await replaceFiles(sequelize, holding, [file], [{ path: src, durationSec: info.durationSec, chapters: info.chapters, trackIndex: 0 }])
    return { originals: aside }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

/** Joins a book's audio files into one M4B with its chapters, then swaps it in. */
export async function mergeToM4b(sequelize: Sequelize, holdingId: string, opts: { bitrate?: string; keepOriginals?: boolean } = {}) {
  const { holding, tracks } = await tracksOf(holdingId)
  if (tracks.length < 2) throw new Error('This book is already one file')
  for (const tr of tracks) if (!existsSync(tr.file.get('path') as string)) throw new Error(`Missing file: ${path.basename(tr.file.get('path') as string)}`)
  if (tracks.some((t) => !t.duration)) await probeHolding(holdingId)
  const fresh = await tracksOf(holdingId)
  const chapters = bookChapters(fresh.tracks)
  const work = (holding.get('edition') as Edition).get('work') as Work
  const folder = folderOf(holding, fresh.tracks)
  const title = (work.get('title') as string) || 'Audiobook'
  let out = path.join(folder, `${safeSegment(title) || 'Audiobook'}.m4b`)
  for (let n = 2; existsSync(out); n++) out = path.join(folder, `${safeSegment(title) || 'Audiobook'} (${n}).m4b`)
  const bitrate = /^\d{2,3}k$/.test(opts.bitrate ?? '') ? opts.bitrate : '64k'
  await toM4b({
    files: fresh.tracks.map((t) => t.file.get('path') as string),
    out,
    title,
    authors: [],
    chapters: chapters.map((c) => ({ title: c.title, durationSec: c.end - c.start })),
    bitrate
  })
  const info = await probeAudio(out)
  const aside = putAside(
    fresh.tracks.map((t) => t.file.get('path') as string),
    folder,
    opts.keepOriginals !== false
  )
  await replaceFiles(sequelize, holding, fresh.tracks.map((t) => t.file), [{ path: out, durationSec: info.durationSec, chapters: info.chapters, trackIndex: 0 }])
  return { file: path.basename(out), originals: aside }
}

/** Cuts a one-file book into a file per chapter, without re-encoding. */
export async function splitByChapter(sequelize: Sequelize, holdingId: string, opts: { keepOriginals?: boolean; signal?: AbortSignal; onProgress?: (f: number) => Promise<void> } = {}) {
  const { holding, tracks } = await tracksOf(holdingId)
  if (tracks.length !== 1) throw new Error('Only a book that is one file can be split')
  const file = tracks[0].file
  const src = file.get('path') as string
  if (!existsSync(src)) throw new Error(`Missing file: ${path.basename(src)}`)
  let chapters = (file.get('chapters') as Chapter[] | null) ?? []
  if (chapters.length < 2) chapters = (await probeAudio(src)).chapters
  if (chapters.length < 2) throw new Error('The book needs at least two chapters to split; add them in the chapter editor first')
  const folder = folderOf(holding, tracks)
  const ext = path.extname(src).toLowerCase() === '.mp3' ? '.mp3' : path.extname(src).toLowerCase() === '.m4b' ? '.m4a' : path.extname(src).toLowerCase()
  const width = String(chapters.length).length < 2 ? 2 : String(chapters.length).length
  const made: { path: string; durationSec: number | null; chapters: Chapter[]; trackIndex: number }[] = []
  const tmp = mkdtempSync(path.join(folder, '.bnx-split-'))
  try {
    for (const [i, c] of chapters.entries()) {
      const name = `${String(i + 1).padStart(width, '0')} - ${safeSegment(c.title) || `Chapter ${i + 1}`}${ext}`
      const out = path.join(tmp, name)
      const r = await run(
        need('ffmpeg'),
        ['-v', 'error', '-nostdin', '-y', '-ss', String(c.start), '-to', String(c.end), '-i', src, '-map', '0:a', '-map_metadata', '0', '-map_chapters', '-1', '-metadata', `title=${c.title}`, '-metadata', `track=${i + 1}/${chapters.length}`, '-c', 'copy', out],
        opts.signal
      )
      if (r.code !== 0) throw new Error(`ffmpeg could not cut "${c.title}": ${r.stderr.trim().split('\n')[0]}`)
      const len = c.end - c.start
      made.push({ path: name, durationSec: len, chapters: [{ title: c.title, start: 0, end: len }], trackIndex: i })
      await opts.onProgress?.((i + 1) / chapters.length)
    }
    const aside = putAside([src], folder, opts.keepOriginals !== false)
    for (const m of made) {
      const dest = path.join(folder, m.path)
      renameSync(path.join(tmp, m.path), dest)
      m.path = dest
    }
    await replaceFiles(sequelize, holding, [file], made)
    return { files: made.length, originals: aside }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

/** Suggested chapters from the quiet stretches across all of a book's files. */
export async function suggestChapters(holdingId: string, opts: { noiseDb?: number; minSec?: number; minChapterSec?: number; signal?: AbortSignal; onProgress?: (f: number) => Promise<void> } = {}) {
  let { tracks, duration } = await tracksOf(holdingId)
  if (tracks.some((t) => !t.duration)) {
    await probeHolding(holdingId)
    ;({ tracks, duration } = await tracksOf(holdingId))
  }
  const silences: { start: number; end: number }[] = []
  for (const [i, tr] of tracks.entries()) {
    for (const s of await detectSilences(tr.file.get('path') as string, opts)) silences.push({ start: tr.start + s.start, end: tr.start + s.end })
    // A file boundary counts as a pause.
    if (i > 0) silences.push({ start: tr.start - 0.5, end: tr.start + 0.5 })
    await opts.onProgress?.((i + 1) / tracks.length)
  }
  return chaptersFromSilences(silences, duration, opts.minChapterSec)
}

const cacheRoot = () => path.join(process.env.CACHE_DIR ?? path.join(os.tmpdir(), 'biblionox-cache'), 'silences')

/** Pauses longer than this are jumped over when skip silence is on. */
export const SKIP_SILENCE_MIN_SEC = 0.75

function silenceKey(tracks: Track[]) {
  return createHash('sha256')
    .update(tracks.map((t) => `${t.file.get('id')}:${t.duration}`).join('|'))
    .digest('hex')
    .slice(0, 16)
}

/** The saved pause map for a book, or null when it hasn't been made (or the files changed since). */
export async function silenceMap(holdingId: string): Promise<{ start: number; end: number }[] | null> {
  const { tracks } = await tracksOf(holdingId)
  const file = path.join(cacheRoot(), `${holdingId}.json`)
  if (!existsSync(file)) return null
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { key: string; silences: { start: number; end: number }[] }
    return saved.key === silenceKey(tracks) ? saved.silences : null
  } catch {
    return null
  }
}

/** Finds the pauses in a book, in book time, for players to skip over. */
export async function buildSilenceMap(holdingId: string, opts: { signal?: AbortSignal; onProgress?: (f: number) => Promise<void> } = {}) {
  let { tracks } = await tracksOf(holdingId)
  if (tracks.some((t) => !t.duration)) {
    await probeHolding(holdingId)
    ;({ tracks } = await tracksOf(holdingId))
  }
  const silences: { start: number; end: number }[] = []
  for (const [i, tr] of tracks.entries()) {
    for (const s of await detectSilences(tr.file.get('path') as string, { noiseDb: -40, minSec: SKIP_SILENCE_MIN_SEC, signal: opts.signal })) {
      silences.push({ start: Math.round((tr.start + s.start) * 100) / 100, end: Math.round((tr.start + s.end) * 100) / 100 })
    }
    await opts.onProgress?.((i + 1) / tracks.length)
  }
  mkdirSync(cacheRoot(), { recursive: true })
  writeFileSync(path.join(cacheRoot(), `${holdingId}.json`), JSON.stringify({ key: silenceKey(tracks), silences }))
  return silences
}
