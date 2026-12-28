import { randomUUID } from 'node:crypto'
import type { Access } from '../auth/access.js'
import { holdingAllowed } from '../auth/access.js'
import { latestEvents, recordProgress } from '../library/progress.js'
import { Edition, Holding, ReadingSession, SESSION_KINDS } from '../model/index.js'
import { JournalInputError } from './service.js'

/** Reading that was not measured by a reader here: a print book, or time kept with a timer. */

const bad = (m: string) => new JournalInputError(m)
const DAY = 86_400_000

const page = (v: unknown, key: string) => {
  if (v === undefined || v === null || v === '') return null
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 100_000) throw bad(`${key} must be a page number`)
  return v
}

async function copies(workId: string, access: Access) {
  const rows = await Holding.findAll({ attributes: ['id', 'libraryId'], include: [{ model: Edition, as: 'edition', required: true, attributes: ['format', 'pageCount'], where: { workId } }] })
  return rows.filter((h) => holdingAllowed(access, h.get('libraryId') as string | null)).map((h) => ({ id: h.get('id') as string, format: (h.get('edition') as Edition).get('format') as string, pages: (h.get('edition') as Edition).get('pageCount') as number | null }))
}

/** Adds a sitting by hand. Null when there is no copy of the book this person can open. */
export async function logSession(userId: string, workId: string, access: Access, input: unknown) {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const minutes = raw.minutes
  if (typeof minutes !== 'number' || !(minutes >= 1) || minutes > 1440) throw bad('minutes must be 1 to 1440')
  const seconds = Math.round(minutes * 60)
  const startedAt = raw.startedAt === undefined ? new Date(Date.now() - seconds * 1000) : new Date(String(raw.startedAt))
  if (Number.isNaN(startedAt.getTime())) throw bad("startedAt isn't a date")
  const endedAt = new Date(startedAt.getTime() + seconds * 1000)
  // A minute of grace, for a phone whose clock is a little ahead.
  if (endedAt.getTime() > Date.now() + 60_000) throw bad('That is in the future')
  const kind = raw.kind ?? 'read'
  if (!(SESSION_KINDS as readonly unknown[]).includes(kind)) throw bad(`kind must be one of ${SESSION_KINDS.join(', ')}`)
  const from = page(raw.fromPage, 'fromPage')
  const to = page(raw.toPage, 'toPage')
  if (from !== null && to !== null && to < from) throw bad('The last page is before the first')

  const all = await copies(workId, access)
  if (!all.length) return null
  // Time with a print book belongs to the print copy; otherwise the one opened last.
  const opened = (await latestEvents(userId, { holdingIds: all.map((c) => c.id) }))[0]?.get('holdingId')
  const copy = all.find((c) => c.format === 'physical') ?? all.find((c) => c.id === opened) ?? all[0]
  const total = copy.pages ?? all.find((c) => c.pages)?.pages ?? null
  if (total && to !== null && to > total) throw bad(`This book has ${total} pages`)
  const share = (p: number | null) => (p !== null && total ? p / total : null)

  const session = await ReadingSession.create({
    id: randomUUID(),
    userId,
    holdingId: copy.id,
    kind,
    device: null,
    startedAt,
    endedAt,
    seconds,
    fromFraction: share(from),
    toFraction: share(to),
    pages: from !== null && to !== null ? to - from : null
  })
  const reached = share(to)
  // The sitting is already kept, so only the place moves on, and never back over a newer one.
  if (reached !== null) await recordProgress({ userId, holdingId: copy.id, fraction: reached, finished: reached >= 1, at: endedAt }, undefined, { journal: false })
  return session
}

/** How much a day gets a book finished by a date, counting today. */
export async function finishPlan(userId: string, workId: string, access: Access, finishBy: string | null, today: string) {
  if (!finishBy) return null
  const days = Math.round((Date.parse(finishBy) - Date.parse(today)) / DAY) + 1
  const all = await copies(workId, access)
  const fraction = ((await latestEvents(userId, { holdingIds: all.map((c) => c.id) }))[0]?.get('fraction') as number | undefined) ?? 0
  const left = Math.max(0, 1 - fraction)
  const pages = all.find((c) => c.pages)?.pages ?? null
  const span = Math.max(1, days)
  return { days: Math.max(0, days), percentLeft: Math.round(left * 100), percentPerDay: Math.round((left * 1000) / span) / 10, pagesPerDay: pages ? Math.ceil(Math.round((left * pages * 100) / span) / 100) : null }
}
