import { Op, type Transaction } from 'sequelize'
import { trackProgress } from '../journal/track.js'
import { Edition, Holding, ProgressEvent } from '../model/index.js'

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

const tell = (userId: string) => void listener?.(userId).catch((err) => console.error('After a progress save:', err instanceof Error ? err.message : err))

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
    await trackProgress({ userId: input.userId, holdingId: input.holdingId, fraction, finished: input.finished, device: input.device, at }, transaction)
    if (transaction) transaction.afterCommit(() => tell(input.userId))
    else tell(input.userId)
  }
  return event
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
