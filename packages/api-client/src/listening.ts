import type { Chapter, Timeline } from './timeline.js'

/** Player settings that follow a person between devices. */
export interface ListeningSettings {
  speed: number
  /** 1 plays as recorded; up to 3. */
  volumeBoost: number
  skipSilence: boolean
  /** Loud and quiet passages closer together. Servers before this setting leave it out. */
  evenLoudness?: boolean
  smartRewind: boolean
  shakeToExtend: boolean
  skipBack: number
  skipForward: number
  autoAdvance: boolean
  /** Go on to the next book of a series after a short countdown. */
  autoNextInSeries: boolean
}

/** Only these can differ per book. */
export type BookSettings = Partial<Pick<ListeningSettings, 'speed' | 'volumeBoost' | 'skipSilence' | 'evenLoudness'>>

export interface SettingsResponse {
  defaults: Partial<ListeningSettings>
  book: BookSettings
  effective: ListeningSettings
}

export const DEFAULT_LISTENING: ListeningSettings = {
  speed: 1,
  volumeBoost: 1,
  skipSilence: false,
  evenLoudness: false,
  smartRewind: true,
  shakeToExtend: true,
  skipBack: 30,
  skipForward: 30,
  autoAdvance: true,
  autoNextInSeries: false
}

/** Seconds the next book of a series waits before it starts by itself. */
export const NEXT_BOOK_COUNTDOWN = 10

export interface Pause {
  start: number
  end: number
}

/**
 * How far to go back when playback resumes after a pause: nothing for a moment's pause, more the
 * longer it was, up to 30 seconds after an hour or more.
 */
export function smartRewindSeconds(pausedMs: number): number {
  const s = pausedMs / 1000
  if (s < 5) return 0
  if (s < 60) return 3
  if (s < 5 * 60) return 10
  if (s < 60 * 60) return 20
  return 30
}

export type SleepTimer = null | { kind: 'minutes'; until: number; minutes: number } | { kind: 'chapter'; chapter: number }

/** Whether a sleep timer has run out at this position and time. */
export function sleepDue(sleep: SleepTimer, timeline: Pick<Timeline, 'chapters'>, position: number, now = Date.now()): boolean {
  if (!sleep) return false
  if (sleep.kind === 'minutes') return now >= sleep.until
  const ch = timeline.chapters[sleep.chapter]
  return !!ch && position >= ch.end - 0.5
}

/** How long before a sleep timer stops that the sound starts to ease down. */
export const SLEEP_FADE_SECONDS = 20

/**
 * How loud to play as a sleep timer runs out, as a share of the normal volume: 1 until the last
 * seconds, then easing down. It stops short of silence, so the last words can still be made out.
 */
export function sleepFade(sleep: SleepTimer, timeline: Pick<Timeline, 'chapters'>, position: number, rate = 1, now = Date.now()): number {
  if (!sleep) return 1
  let left: number
  if (sleep.kind === 'minutes') left = (sleep.until - now) / 1000
  else {
    const ch = timeline.chapters[sleep.chapter]
    if (!ch) return 1
    // The timer stops half a second before the chapter's end (see sleepDue).
    left = (ch.end - 0.5 - position) / (rate || 1)
  }
  if (left >= SLEEP_FADE_SECONDS) return 1
  const share = Math.max(0, left) / SLEEP_FADE_SECONDS
  return Math.max(0.05, share * share)
}

/** A sleep timer restarted by a shake: the same length again, or the next chapter's end. */
export function extendSleep(sleep: SleepTimer, now = Date.now()): SleepTimer {
  if (!sleep) return null
  if (sleep.kind === 'minutes') return { ...sleep, until: now + sleep.minutes * 60_000 }
  return { kind: 'chapter', chapter: sleep.chapter + 1 }
}

/** Seconds left on a sleep timer, for display. */
export function sleepRemaining(sleep: SleepTimer, timeline: Pick<Timeline, 'chapters'>, position: number, rate = 1, now = Date.now()): number {
  if (!sleep) return 0
  if (sleep.kind === 'minutes') return Math.max(0, (sleep.until - now) / 1000)
  const ch = timeline.chapters[sleep.chapter]
  return ch ? Math.max(0, (ch.end - position) / (rate || 1)) : 0
}

/**
 * Where to jump when skip silence is on: the end of the pause this position is in (less a short
 * lead-in, so words aren't clipped), or null when it isn't in one.
 */
export function pauseSkip(pauses: Pause[], position: number, leadIn = 0.25): number | null {
  // Pauses come sorted; find the last one starting at or before the position.
  let lo = 0
  let hi = pauses.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (pauses[mid].start <= position) {
      found = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  if (found < 0) return null
  const p = pauses[found]
  const target = p.end - leadIn
  return position < target - 0.1 ? target : null
}

/** A bookmark's place in an audiobook, stored as a media fragment. */
export const audioLocator = (seconds: number) => `#t=${Math.max(0, Math.round(seconds * 10) / 10)}`

/** A clip: a stretch of an audiobook, stored the same way with its end. */
export const clipLocator = (from: number, to: number) => `${audioLocator(from)},${audioLocator(to).slice(3)}`

export function locatorSeconds(locator: string | null | undefined): number | null {
  const m = /^#t=([\d.]+)(,[\d.]+)?$/.exec(locator ?? '')
  return m ? Number(m[1]) : null
}

/** Where a clip ends; null for a bookmark. */
export function locatorEnd(locator: string | null | undefined): number | null {
  const m = /^#t=[\d.]+,([\d.]+)$/.exec(locator ?? '')
  return m ? Number(m[1]) : null
}

/** Gain for a volume boost, in decibels (for equalisers that take dB). */
export const boostDb = (boost: number) => Math.round(20 * Math.log10(Math.max(1, boost)) * 10) / 10

export type { Chapter }

/** Seconds to leave out at the start and end of a podcast's episodes. */
export interface EpisodeSkips {
  start: number
  end: number
}

/**
 * What to do at a place in an episode: go past its opening, or stop because only its ending is
 * left. Nothing when the episode is too short to leave anything in between.
 */
export function episodeSkip(skips: EpisodeSkips, position: number, duration: number): { to: number } | { ended: true } | null {
  if (duration && duration <= skips.start + skips.end + 1) return null
  if (position < skips.start) return { to: skips.start }
  if (skips.end && duration && position >= duration - skips.end) return { ended: true }
  return null
}
