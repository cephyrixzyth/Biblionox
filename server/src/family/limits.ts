import type { NextFunction, Request, Response } from 'express'
import { cleanZone, dayKey, sessionsBetween } from '../journal/stats.js'
import { FamilyLimit, type User } from '../model/index.js'

export interface Limits {
  dailyMinutes: number | null
  quietFrom: string | null
  quietTo: string | null
  tz: string
}

export interface LimitNow {
  /** Why the books are shut, or null while they are open. */
  stop: 'time' | 'bedtime' | null
  dailyMinutes: number | null
  minutesLeft: number | null
  /** When bedtime ends, while it is bedtime. */
  until: string | null
}

const NONE: Limits = { dailyMinutes: null, quietFrom: null, quietTo: null, tz: 'UTC' }
const DAY = 86_400_000
const bad = (message: string) => Object.assign(new Error(message), { name: 'BadInput' })

/** A child's account is one an admin gave an age limit. Turning on kids mode for oneself doesn't make one. */
export const isChild = (user: User) => user.get('role') !== 'admin' && user.get('maxAgeRating') != null

const json = (row: FamilyLimit | null): Limits =>
  row ? { dailyMinutes: row.get('dailyMinutes') as number | null, quietFrom: row.get('quietFrom') as string | null, quietTo: row.get('quietTo') as string | null, tz: row.get('tz') as string } : NONE

export const limitsOf = async (userId: string) => json(await FamilyLimit.findByPk(userId))

export async function saveLimits(userId: string, input: unknown): Promise<Limits> {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const next = { ...(await limitsOf(userId)) }
  if (raw.dailyMinutes !== undefined) {
    const n = raw.dailyMinutes
    if (n !== null && !(Number.isInteger(n) && (n as number) >= 5 && (n as number) <= 1440)) throw bad('The daily time must be 5 to 1440 minutes')
    next.dailyMinutes = n as number | null
  }
  for (const key of ['quietFrom', 'quietTo'] as const) {
    const v = raw[key]
    if (v === undefined) continue
    if (v !== null && !(typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v))) throw bad('Bedtime must be a time such as 20:30')
    next[key] = v as string | null
  }
  if (!next.quietFrom !== !next.quietTo) throw bad('Bedtime needs a start and an end')
  if (raw.tz !== undefined) next.tz = cleanZone(raw.tz)
  const [row, made] = await FamilyLimit.findOrCreate({ where: { userId }, defaults: { userId, ...next } })
  if (!made) await row.update(next)
  return next
}

/** What the limits say at a moment, given the seconds read so far that day. */
export function limitNow(limits: Limits, seconds: number, now: Date): LimitNow {
  const minutesLeft = limits.dailyMinutes === null ? null : Math.max(0, Math.ceil(limits.dailyMinutes - seconds / 60))
  const out = { dailyMinutes: limits.dailyMinutes, minutesLeft, until: null }
  const { quietFrom: from, quietTo: to } = limits
  if (from && to && from !== to) {
    const at = new Intl.DateTimeFormat('en-GB', { timeZone: limits.tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now)
    if (from < to ? at >= from && at < to : at >= from || at < to) return { ...out, stop: 'bedtime', until: to }
  }
  return { ...out, stop: minutesLeft === 0 ? 'time' : null }
}

export async function secondsToday(userId: string, tz: string, now = new Date()): Promise<number> {
  const today = dayKey(now, tz)
  const rows = await sessionsBetween(userId, new Date(now.getTime() - DAY - 3_600_000), new Date(now.getTime() + 60_000))
  return rows.filter((r) => dayKey(r.startedAt, tz) === today).reduce((n, r) => n + r.seconds, 0)
}

export async function limitFor(user: User, now = new Date()): Promise<LimitNow> {
  const id = user.get('id') as string
  const limits = isChild(user) ? await limitsOf(id) : NONE
  return limitNow(limits, limits.dailyMinutes === null ? 0 : await secondsToday(id, limits.tz, now), now)
}

/** Keeps a child's books shut at bedtime and once the day's time is used, whichever app asks for them. */
export function withinLimits(req: Request, res: Response, next: NextFunction) {
  if (req.method !== 'GET' || !isChild(req.user!)) return next()
  limitFor(req.user!).then(
    ({ stop }) => {
      if (!stop) return next()
      res.status(403).json({ error: stop === 'bedtime' ? 'It is bedtime. The books open again in the morning.' : "Today's reading time is used up. The books open again tomorrow.", code: 'reading-limit' })
    },
    next
  )
}
