import { buildTimeline, locate, type FileInfo, type HoldingInfo, type Timeline, type WorkDetail } from '@biblionox/api-client'

/** Everything the player needs to know about one audiobook. */
export interface AudioBook {
  workId: string
  holdingId: string
  title: string
  author: string
  timeline: Timeline
}

export const AUDIO = /^audio\//

export function audioFiles(holding: HoldingInfo): FileInfo[] {
  return (holding.files ?? []).filter((f) => AUDIO.test(f.mime))
}

/** The audiobook copies of a work that have audio files. */
export function audioHoldings(work: WorkDetail): HoldingInfo[] {
  return work.editions.filter((e) => e.format === 'audiobook').flatMap((e) => e.holdings.filter((h) => audioFiles(h).length > 0))
}

export function authorsOf(work: Pick<WorkDetail, 'contributors'>): string {
  const authors = work.contributors.filter((c) => c.role === 'author' || c.role === 'aut')
  return (authors.length ? authors : work.contributors.slice(0, 1)).map((c) => c.name).join(', ')
}

export function audioBook(work: WorkDetail, holding: HoldingInfo): AudioBook {
  return { workId: work.id, holdingId: holding.id, title: work.title, author: authorsOf(work), timeline: buildTimeline(audioFiles(holding)) }
}

/** The player's track id for a file of a book; unique per holding so books never share queue entries. */
export const trackId = (holdingId: string, fileId: string) => `${holdingId}:${fileId}`

/**
 * Where to start when a book is picked from a car screen, which always starts at a track.
 * Picking the track that holds the saved place, or an earlier one, resumes at the saved place;
 * picking a later track starts that track from its beginning.
 */
export function resumeTarget(timeline: Timeline, savedSec: number | null, pickedIndex: number): number {
  const picked = timeline.tracks[pickedIndex]?.start ?? 0
  if (!savedSec || savedSec < 5 || savedSec >= timeline.duration - 5) return picked
  return locate(timeline, savedSec).index >= pickedIndex ? savedSec : picked
}
