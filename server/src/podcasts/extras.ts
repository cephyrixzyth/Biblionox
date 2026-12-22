import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, stat, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { probeAudio } from '../audio/tools.js'
import { APP_NAME } from '../meta.js'
import type { PodcastEpisode } from '../model/index.js'
import { cacheDir } from '../sync/kepub.js'
import { parseDuration } from './feed.js'
import { guardedFetch } from '../net/guard.js'

export interface EpisodeChapter {
  title: string
  start: number
  end: number | null
  /** A web page the show gives for this chapter. */
  url?: string
}

export interface TranscriptCue {
  /** Null when the transcript carries no times. */
  start: number | null
  end: number | null
  speaker?: string
  text: string
}

const MAX_BYTES = 10 * 1024 * 1024
const MAX_CUES = 20_000
const DAY = 86_400_000

/** "01:02:03.500", "02:03,500" or plain seconds. */
const clock = (s: string | undefined): number | null => {
  const v = s?.trim().replace(',', '.')
  if (!v) return null
  if (/^0+(:0+)*(\.0+)?$/.test(v)) return 0
  return parseDuration(v) ?? null
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', lrm: '', rlm: '' }
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e: string) => {
    if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? all
    const n = /^#x/i.test(e) ? Number.parseInt(e.slice(2), 16) : Number.parseInt(e.slice(1), 10)
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''
  })
const tidy = (s: string) => decode(s.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim()

/** Reads a Podcasting 2.0 chapters file. */
export function parseChapters(body: string): EpisodeChapter[] {
  const doc = JSON.parse(body) as { chapters?: unknown }
  if (!Array.isArray(doc.chapters)) return []
  const list = (doc.chapters as Record<string, unknown>[])
    // "toc": false marks a picture or link change, not a chapter.
    .filter((c) => c && typeof c === 'object' && c.toc !== false && Number.isFinite(Number(c.startTime)) && Number(c.startTime) >= 0)
    .map((c) => ({
      title: typeof c.title === 'string' ? tidy(c.title).slice(0, 300) : '',
      start: Number(c.startTime),
      end: c.endTime != null && Number(c.endTime) > Number(c.startTime) ? Number(c.endTime) : null,
      ...(typeof c.url === 'string' && /^https?:\/\//i.test(c.url) ? { url: c.url } : {})
    }))
    .sort((a, b) => a.start - b.start)
    .slice(0, 1000)
  return list.map((c, i) => ({ ...c, title: c.title || String(i + 1), end: c.end ?? list[i + 1]?.start ?? null }))
}

/** Reads WebVTT and SRT, which differ only in details that don't matter here. */
function parseCues(body: string): TranscriptCue[] {
  const cues: TranscriptCue[] = []
  for (const block of body.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
    const lines = block.split('\n')
    const at = lines.findIndex((l) => l.includes('-->'))
    if (at < 0) continue
    const [from, to] = lines[at].split('-->')
    const start = clock(from)
    if (start === null) continue
    const raw = lines.slice(at + 1).join(' ')
    const text = tidy(raw)
    if (!text) continue
    const voice = /<v(?:\.[^\s>]*)?\s+([^>]+)>/i.exec(raw)?.[1]
    cues.push({ start, end: clock(to?.trim().split(/\s+/)[0]), ...(voice ? { speaker: tidy(voice) } : {}), text })
  }
  return cues
}

function parseJsonTranscript(body: string): TranscriptCue[] {
  const doc = JSON.parse(body) as { segments?: unknown }
  if (!Array.isArray(doc.segments)) return []
  return (doc.segments as Record<string, unknown>[])
    .filter((s) => s && typeof s === 'object')
    .map((s) => {
      const start = Number(s.startTime)
      const end = Number(s.endTime)
      return {
        start: s.startTime != null && Number.isFinite(start) ? start : null,
        end: s.endTime != null && Number.isFinite(end) ? end : null,
        ...(typeof s.speaker === 'string' && s.speaker.trim() ? { speaker: tidy(s.speaker) } : {}),
        text: typeof s.body === 'string' ? tidy(s.body) : ''
      }
    })
    .filter((c) => c.text)
}

const SENTENCE_END = /[.!?…。！？]["'”’)\]]*$/

/** Joins the short lines captions come in into sentences or so, keeping the first line's time. */
export function joinCues(cues: TranscriptCue[]): TranscriptCue[] {
  const out: TranscriptCue[] = []
  for (const c of cues) {
    const last = out[out.length - 1]
    const sameVoice = last && (c.speaker === undefined || c.speaker === last.speaker)
    if (last && sameVoice && last.start !== null && c.start !== null && last.text.length < 240 && !SENTENCE_END.test(last.text) && c.start - (last.end ?? c.start) < 2) {
      last.text += ` ${c.text}`
      last.end = c.end
    } else out.push({ ...c })
  }
  return out
}

/** Reads a transcript in any of the formats feeds use: WebVTT, SRT, JSON, HTML or plain text. */
export function parseTranscript(body: string): TranscriptCue[] {
  const head = body.slice(0, 500).trimStart()
  let cues: TranscriptCue[]
  if (/^\uFEFF?WEBVTT/.test(head) || /\d[,.]\d{3}\s*-->/.test(body.slice(0, 5000))) cues = joinCues(parseCues(body))
  else if (head.startsWith('{')) cues = joinCues(parseJsonTranscript(body))
  else {
    const html = /<(?:!doctype|html|body|p|div|br|cite|time)\b/i.test(body.slice(0, 5000))
    const plain = html
      ? body
          .replace(/<(script|style|head|title)\b[\s\S]*?<\/\1\s*>/gi, '')
          .replace(/<br\s*\/?>/gi, '\n')
          .replace(/<\/(p|div|li|h\d|cite|blockquote)\s*>/gi, '\n\n')
      : body
    cues = plain
      .replace(/\r\n?/g, '\n')
      .split(/\n{2,}/)
      .map((p) => ({ start: null, end: null, text: tidy(p) }))
      .filter((c) => c.text)
  }
  return cues.slice(0, MAX_CUES)
}

/** Gets a small text file a feed points at. A copy is kept for a day, and stands in when the site is down. */
async function fetchCached(url: string): Promise<string> {
  const file = path.join(cacheDir(), 'podcasts', createHash('sha256').update(url).digest('hex'))
  const kept = await stat(file).catch(() => null)
  if (kept && Date.now() - kept.mtimeMs < DAY) return readFile(file, 'utf8')
  try {
    const res = await guardedFetch(url, { headers: { 'User-Agent': APP_NAME }, signal: AbortSignal.timeout(30_000) })
    if (!res.ok || !res.body) throw new Error(`The show's site answered ${res.status}`)
    const parts: Uint8Array[] = []
    let size = 0
    for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += part.length
      if (size > MAX_BYTES) throw new Error('The file is too large')
      parts.push(part)
    }
    const body = Buffer.concat(parts).toString('utf8')
    await mkdir(path.dirname(file), { recursive: true })
    const tmp = `${file}.${randomUUID()}.tmp`
    await writeFile(tmp, body)
    await rename(tmp, file)
    return body
  } catch (err) {
    if (!kept) throw err
    // Try the site again in an hour, not at every request.
    const at = new Date(Date.now() - DAY + 3_600_000)
    await utimes(file, at, at).catch(() => undefined)
    return readFile(file, 'utf8')
  }
}

/** An episode's chapters: from the feed's chapters file, else the ones inside a downloaded file. */
export async function episodeChapters(e: PodcastEpisode): Promise<EpisodeChapter[]> {
  const url = e.get('chaptersUrl') as string | null
  if (url) {
    try {
      const found = parseChapters(await fetchCached(url))
      if (found.length) return found
    } catch {
      // Fall back to the file's own chapters.
    }
  }
  const file = e.get('filePath') as string | null
  if (e.get('status') === 'downloaded' && file && existsSync(file)) {
    try {
      const { chapters } = await probeAudio(file)
      return (chapters ?? []).map((c) => ({ title: c.title, start: c.start, end: c.end }))
    } catch {
      // No ffprobe, or a file it can't read.
    }
  }
  return []
}

export async function episodeTranscript(e: PodcastEpisode): Promise<TranscriptCue[]> {
  const url = e.get('transcriptUrl') as string | null
  return url ? parseTranscript(await fetchCached(url)) : []
}
