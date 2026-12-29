export interface Jump {
  /** Where playing was before the jump, in seconds. */
  from: number
  at: number
}

/** A move smaller than this is a skip back or on, not a jump someone would want undone. */
const FAR = 60
/** Moves this close together, in milliseconds, are one: dragging the bar makes many. */
const TOGETHER = 2000
const KEPT = 10

export function noteJump(list: Jump[], from: number, to: number, now: number): Jump[] {
  const last = list.at(-1)
  if (last && now - last.at < TOGETHER) return [...list.slice(0, -1), { from: last.from, at: now }]
  return Math.abs(to - from) < FAR ? list : [...list, { from, at: now }].slice(-KEPT)
}
