/**
 * Release radar and update timing: guesses when a series' next chapter is due from the spacing of
 * its past releases, and how soon to ask the source again.
 */

const DAY = 86_400_000
const HOUR = 3_600_000

/** How often a followed series is asked for new chapters, unless smart checks stretch it. */
export const BASE_CHECK_MS = 6 * HOUR
/** Smart checks never leave a series alone longer than this. */
export const MAX_CHECK_MS = 3 * DAY
/** A series with no new chapter for this long counts as quiet. */
export const QUIET_AFTER_MS = 30 * DAY

export type RadarState = 'expected' | 'due' | 'late' | 'stopped' | 'unknown'

export interface Radar {
  state: RadarState
  /** When the next chapter is expected (ISO), for states expected, due and late. */
  expectedAt: string | null
  /** Typical days between chapters. */
  intervalDays: number | null
  /** 0 (Sunday) to 6, when most chapters come out on the same weekday every week or so. */
  usualWeekday: number | null
  /** Releases the guess is based on. */
  basedOn: number
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

/**
 * Release times are the first time each chapter number appeared (a source's date, or when this
 * server first saw it). A guess needs at least four releases that are mostly evenly spaced, and a
 * series that is still running. After three missed intervals (and at least two weeks) the series
 * counts as stopped and no guess is made.
 */
export function radarFor(releases: Date[], options: { now?: Date; finished?: boolean } = {}): Radar {
  const now = options.now ?? new Date()
  const none = (state: RadarState, basedOn: number): Radar => ({ state, expectedAt: null, intervalDays: null, usualWeekday: null, basedOn })
  const times = [...new Set(releases.map((d) => d.getTime()).filter((t) => Number.isFinite(t)))].sort((a, b) => a - b)
  if (options.finished) return none('stopped', times.length)
  if (times.length < 4) return none('unknown', times.length)
  // Chapters released together (a batch) count as one release.
  const groups: number[] = []
  for (const t of times) if (!groups.length || t - groups[groups.length - 1] > 12 * HOUR) groups.push(t)
  if (groups.length < 4) return none('unknown', groups.length)
  const recent = groups.slice(-9)
  const gaps = recent.slice(1).map((t, i) => t - recent[i])
  const typical = median(gaps)
  if (typical < 12 * HOUR) return none('unknown', recent.length)
  const even = gaps.filter((g) => Math.abs(g - typical) <= typical * 0.35).length
  if (even < Math.ceil(gaps.length * 0.6)) return none('unknown', recent.length)
  const last = recent[recent.length - 1]
  const sinceLast = now.getTime() - last
  if (sinceLast > Math.max(3 * typical, 14 * DAY)) return none('stopped', recent.length)

  let expected = last + typical
  let usualWeekday: number | null = null
  if (typical >= 6 * DAY && typical <= 8 * DAY) {
    const days = recent.map((t) => new Date(t).getUTCDay())
    const counts = new Map<number, number>()
    for (const d of days) counts.set(d, (counts.get(d) ?? 0) + 1)
    const [day, count] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]
    if (count >= Math.ceil(days.length * 0.6)) {
      usualWeekday = day
      // Snap the guess to that weekday, at the usual time of day.
      const guess = new Date(expected)
      const shift = (day - guess.getUTCDay() + 7) % 7
      expected += (shift > 3 ? shift - 7 : shift) * DAY
    }
  }
  // Skipped releases: move the guess forward by whole intervals until it is near or ahead.
  while (expected + typical < now.getTime()) expected += typical
  const slack = Math.max(DAY, typical * 0.25)
  const state: RadarState = now.getTime() > expected + slack ? 'late' : now.getTime() >= expected - DAY ? 'due' : 'expected'
  return { state, expectedAt: new Date(expected).toISOString(), intervalDays: Math.round((typical / DAY) * 10) / 10, usualWeekday, basedOn: recent.length }
}

/**
 * When to ask the source again. Without smart checks, every BASE_CHECK_MS. With them, a series
 * whose next chapter isn't due for a while waits until a day before it's due, and a quiet series
 * with no guess waits longer; neither waits more than MAX_CHECK_MS.
 */
export function nextCheckAt(input: { smart: boolean; radar: Radar; lastFoundAt: Date | null; failures?: number; now?: Date }): Date {
  const now = (input.now ?? new Date()).getTime()
  // A failing source is asked again later and later, up to a day.
  if (input.failures && input.failures > 0) return new Date(now + Math.min(DAY, BASE_CHECK_MS * 2 ** Math.min(input.failures - 1, 4)))
  if (!input.smart) return new Date(now + BASE_CHECK_MS)
  const { radar } = input
  if (radar.state === 'expected' && radar.expectedAt) {
    const until = new Date(radar.expectedAt).getTime() - DAY
    return new Date(Math.min(now + MAX_CHECK_MS, Math.max(now + BASE_CHECK_MS, until)))
  }
  if (radar.state === 'due' || radar.state === 'late') return new Date(now + BASE_CHECK_MS)
  const quiet = !input.lastFoundAt || now - input.lastFoundAt.getTime() > QUIET_AFTER_MS
  return new Date(now + (quiet || radar.state === 'stopped' ? MAX_CHECK_MS : BASE_CHECK_MS))
}
