import { buildTimeline, episodeMarks, locate, type EpisodeChapter, type FileInfo, type HoldingInfo, type PodcastEpisode, type Timeline, type WorkDetail } from '@biblionox/api-client'

/** Everything the player needs to know about one audiobook, or one podcast episode. */
export interface AudioBook {
  /** Set for a podcast episode. Its workId and holdingId are then keys of the app's own, unknown to the server. */
  episode?: { id: string; podcastId: string; transcript?: boolean; chapters?: EpisodeChapter[] }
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

export const episodeKey = (episodeId: string) => `episode:${episodeId}`

/** One track, as long as the feed says, and the show's chapters or else one. The player corrects the length once the audio opens. */
export function episodeTimeline(file: FileInfo, duration: number, chapters: EpisodeChapter[] = []): Timeline {
  const marks = episodeMarks(chapters, duration)
  return { tracks: [{ file: { ...file, durationSec: duration }, start: 0, duration }], duration, chapters: marks.length ? marks : [{ title: file.name, start: 0, end: duration }] }
}

/** A podcast episode as the player sees it. Settings are kept per show. */
export function episodeBook(e: PodcastEpisode, show?: { title: string }): AudioBook {
  const file: FileInfo = { id: e.id, name: e.title, format: 'audio', mime: 'audio/mpeg', size: e.size, trackIndex: 0, durationSec: e.durationSec, chapters: null, url: e.audioUrl }
  return {
    workId: `podcast:${e.podcastId}`,
    holdingId: episodeKey(e.id),
    title: e.title,
    author: e.podcastTitle ?? show?.title ?? '',
    timeline: episodeTimeline(file, e.durationSec ?? 0),
    episode: { id: e.id, podcastId: e.podcastId, transcript: !!e.transcriptUrl }
  }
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
