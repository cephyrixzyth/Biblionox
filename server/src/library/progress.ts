import { Op, type Transaction } from 'sequelize'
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

/** Appends a position to the log. Nothing is overwritten, so any device's history can be replayed. */
export async function recordProgress(input: ProgressInput, transaction?: Transaction) {
  const fraction = Math.min(1, Math.max(0, input.fraction))
  return ProgressEvent.create({ ...input, fraction, at: input.at ?? new Date() }, { transaction })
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
