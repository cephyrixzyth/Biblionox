import type { ReadAlongMap, SyncSentence } from '@biblionox/api-client'
import type { Timeline } from '../player/timeline'

export interface TimedSentence extends SyncSentence {
  index: number
  /** Seconds on the player's whole-book timeline. */
  t0: number
  t1: number
}

/**
 * Places each sentence on the player's timeline. The map counts time per track; the player lays
 * tracks end to end, so each track's start is added.
 */
export function placeSentences(data: ReadAlongMap, timeline: Timeline): TimedSentence[] {
  const startOf = new Map(timeline.tracks.map((t) => [t.file.id, t.start]))
  const out: TimedSentence[] = []
  for (const s of data.map.sentences) {
    const fileId = data.audioFileIds[s.track]
    const base = fileId === undefined ? undefined : startOf.get(fileId)
    if (base === undefined) continue
    out.push({ ...s, index: out.length, t0: base + s.start, t1: base + s.end })
  }
  return out.sort((a, b) => a.t0 - b.t0).map((s, index) => ({ ...s, index }))
}

/** The sentence being spoken at a time, or the last one before it; -1 before the first. */
export function sentenceAt(list: TimedSentence[], time: number): number {
  let lo = 0
  let hi = list.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (list[mid].t0 <= time + 1e-6) {
      found = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return found
}
