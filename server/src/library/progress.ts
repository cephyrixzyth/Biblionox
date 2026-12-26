import { Op, type Transaction } from 'sequelize'
import { trackProgress } from '../journal/track.js'
import { Edition, Holding, ProgressEvent } from '../model/index.js'
import { tellFollowers } from '../social/finished.js'

export interface ProgressInput {
  userId: string
  holdingId: string
  fraction: number
  positionSec?: number
  locator?: string
  finished?: boolean
  device?: string
  at?: Date
}

type ProgressListener = (userId: string) => Promise<void>
let listener: ProgressListener | null = null

/** One listener is told about every live save, after it is stored. Trackers use it to sync soon after reading. */
export function onProgress(fn: ProgressListener | null) {
  listener = fn
}

const failed = (err: unknown) => console.error('After a progress save:', err instanceof Error ? err.message : err)
function tell(userId: string, finished: string | null, at: Date) {
  void listener?.(userId).catch(failed)
  if (finished) void tellFollowers(userId, finished, at).catch(failed)
}

/**
 * Appends a position to the log. Nothing is overwritten, so any device's history can be replayed.
 * Live saves also feed the reading journal (sittings and read-throughs); imports of old history
 * pass `journal: false`.
 */
export async function recordProgress(input: ProgressInput, transaction?: Transaction, opts: { journal?: boolean } = {}) {
  const fraction = Math.min(1, Math.max(0, input.fraction))
  const at = input.at ?? new Date()
  const event = await ProgressEvent.create({ ...input, fraction, at }, { transaction })
  if (opts.journal !== false) {
    const finished = await trackProgress({ userId: input.userId, holdingId: input.holdingId, fraction, finished: input.finished, device: input.device, at }, transaction)
    if (transaction) transaction.afterCommit(() => tell(input.userId, finished, at))
    else tell(input.userId, finished, at)
  }
  return event
}

/**
 * The newest position on each copy this person has opened, newest first: one row per copy, picked
 * by the database. The log grows by a row every few seconds of reading or listening, so reading
 * all of it to find the newest (or only its last few hundred rows, which one long sitting fills)
 * gets slow and then wrong.
 */
export async function latestEvents(userId: string, opts: { holdingIds?: string[]; since?: Date; limit?: number } = {}): Promise<ProgressEvent[]> {
  if (opts.holdingIds && !opts.holdingIds.length) return []
  const db = ProgressEvent.sequelize!
  const c = (n: string) => db.getQueryInterface().quoteIdentifier(n)
  const newest = db.literal(
    `(SELECT MAX(x.${c('at')}) FROM ${c('progress_events')} x WHERE x.${c('userId')} = ${c('ProgressEvent')}.${c('userId')} AND x.${c('holdingId')} = ${c('ProgressEvent')}.${c('holdingId')})`
  )
  const out: ProgressEvent[] = []
  const seen = new Set<string>()
  const ids = opts.holdingIds ?? [undefined]
  // Long lists of ids go in parts: some databases cap the parameters of one query.
  for (let i = 0; i < ids.length; i += 500) {
    const part = opts.holdingIds ? { holdingId: { [Op.in]: opts.holdingIds.slice(i, i + 500) } } : {}
    const rows = await ProgressEvent.findAll({
      where: { userId, ...part, at: opts.since ? { [Op.eq]: newest, [Op.gt]: opts.since } : { [Op.eq]: newest } },
      order: [['at', 'DESC']],
      ...(opts.limit && !opts.holdingIds ? { limit: opts.limit } : {})
    })
    // Two saves in the same millisecond would both be "the newest".
    for (const r of rows) {
      const h = r.get('holdingId') as string
      if (!seen.has(h)) {
        seen.add(h)
        out.push(r)
      }
    }
  }
  if (opts.holdingIds && ids.length > 500) out.sort((a, b) => (b.get('at') as Date).getTime() - (a.get('at') as Date).getTime())
  return opts.limit ? out.slice(0, opts.limit) : out
}

/** The newest position for one user on one holding. */
export async function latestProgress(userId: string, holdingId: string) {
  return ProgressEvent.findOne({ where: { userId, holdingId }, order: [['at', 'DESC']] })
}

/**
 * The newest position for one user across every holding of a work, so switching from the
 * audiobook to the ebook resumes at the same point (mapped through the fraction).
 */
export async function latestProgressForWork(userId: string, workId: string) {
  const holdings = await Holding.findAll({
    attributes: ['id'],
    include: [{ model: Edition, as: 'edition', attributes: [], where: { workId } }]
  })
  if (!holdings.length) return null
  return ProgressEvent.findOne({
    where: { userId, holdingId: { [Op.in]: holdings.map((h) => h.get('id') as string) } },
    order: [['at', 'DESC']]
  })
}
