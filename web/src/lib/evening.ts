/** Hours of the day a setting is on for, such as 20:00 to 07:00. */

const minutes = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3))
const DAY = 24 * 60

export const isTime = (v: unknown): v is string => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v)

/** Minutes since the hours began, or null outside them. They may run past midnight. */
function since(from: string, to: string, now: Date): number | null {
  const start = minutes(from)
  const long = (minutes(to) - start + DAY) % DAY
  const gone = (now.getHours() * 60 + now.getMinutes() - start + DAY) % DAY
  return gone < long ? gone : null
}

export const during = (from: string, to: string, now: Date) => since(from, to, now) !== null

/** Minutes a tint takes to reach its full strength, so the page doesn't change colour at once. */
const RISE = 30

/** From 0 outside the hours to 1, over the first half hour of them. */
export function strengthAt(from: string, to: string, now: Date): number {
  const gone = since(from, to, now)
  return gone === null ? 0 : Math.min(1, gone / RISE)
}
