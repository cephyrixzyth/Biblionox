import type { FileInfo } from '@biblionox/api-client'

export interface Chapter {
  title: string
  start: number
  end: number
}

export interface Timeline {
  tracks: { file: FileInfo; start: number; duration: number }[]
  duration: number
  chapters: Chapter[]
}

/** Lays an audiobook's tracks end to end, so one position in seconds covers the whole book. */
export function buildTimeline(files: FileInfo[]): Timeline {
  const sorted = files.slice().sort((a, b) => (a.trackIndex ?? 0) - (b.trackIndex ?? 0))
  let t = 0
  const tracks = sorted.map((file) => {
    const duration = file.durationSec ?? 0
    const track = { file, start: t, duration }
    t += duration
    return track
  })
  const chapters: Chapter[] = []
  for (const tr of tracks) {
    if (tr.file.chapters?.length) for (const c of tr.file.chapters) chapters.push({ title: c.title, start: tr.start + c.start, end: tr.start + c.end })
    else chapters.push({ title: tr.file.name.replace(/\.[^.]+$/, ''), start: tr.start, end: tr.start + tr.duration })
  }
  return { tracks, duration: t, chapters }
}

/** The track holding a book position, and the offset inside it. */
export function locate(tl: Timeline, position: number): { index: number; offset: number } {
  for (let i = tl.tracks.length - 1; i >= 0; i--) if (position >= tl.tracks[i].start) return { index: i, offset: position - tl.tracks[i].start }
  return { index: 0, offset: 0 }
}

export function chapterAt(tl: Timeline, position: number): number {
  for (let i = tl.chapters.length - 1; i >= 0; i--) if (position >= tl.chapters[i].start) return i
  return 0
}

export function formatTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}
