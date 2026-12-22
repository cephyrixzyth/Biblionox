import type { Request } from 'express'

// Slows down password and code guessing: after too many failures from one address, or for one
// account, sign-in is refused for a while. Kept in memory, so it resets when the server restarts.

const WINDOW_MS = 15 * 60_000
const PER_ACCOUNT = 10
const PER_ADDRESS = 50

const failures = new Map<string, number[]>()

const recent = (key: string, now: number) => (failures.get(key) ?? []).filter((t) => now - t < WINDOW_MS)

export const clientIp = (req: Request) => (req.ip || req.socket.remoteAddress || '').replace(/^::ffff:/, '')

/** Seconds to wait before trying again, or 0 when a try is allowed. */
export function retryAfter(req: Request, account: string): number {
  const now = Date.now()
  const checks: [string, number][] = [
    [`a:${account.toLowerCase()}`, PER_ACCOUNT],
    [`i:${clientIp(req)}`, PER_ADDRESS]
  ]
  let wait = 0
  for (const [key, limit] of checks) {
    const list = recent(key, now)
    if (list.length >= limit) wait = Math.max(wait, Math.ceil((list[0] + WINDOW_MS - now) / 1000))
  }
  return wait
}

export function recordFailure(req: Request, account: string) {
  const now = Date.now()
  // Drop keys whose tries have all aged out. Clearing the whole map instead would let a flood
  // of made-up account names wipe the count for a real one.
  if (failures.size > 10_000) {
    for (const [key, list] of failures) if (!list.some((t) => now - t < WINDOW_MS)) failures.delete(key)
    if (failures.size > 50_000) failures.clear()
  }
  for (const key of [`a:${account.toLowerCase()}`, `i:${clientIp(req)}`]) failures.set(key, [...recent(key, now), now])
}

export function clearFailures(account: string) {
  failures.delete(`a:${account.toLowerCase()}`)
}

export function resetRateLimits() {
  failures.clear()
}
