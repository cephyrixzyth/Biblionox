import { Op, type Transaction } from 'sequelize'
import { Edition, Holding, Read, ReadingSession, WorkUserState } from '../model/index.js'

/** A gap longer than this between two saved positions starts a new sitting. */
export const SESSION_GAP_MS = 10 * 60_000

export interface TrackInput {
  userId: string
  holdingId: string
  fraction: number
  finished?: boolean
  device?: string
  at: Date
}

/**
 * Turns saved positions into the reading journal, for every device alike: each position extends
 * the person's current sitting with that book (or starts one after a long gap), the first position
 * opens a read-through, and a finish closes it. Time counts wall-clock between positions, so a gap
 * longer than SESSION_GAP_MS adds nothing.
 */
// Saves for one person are tracked one after another. Two at once (a phone sending its offline
// queue while the browser saves, say) both found no open sitting or read-through and each made
// one, and both added their time to the same sitting from the same starting value. Saves inside
// a caller's transaction are left out of the line: one waiting behind a save that waits for that
// transaction's lock would never finish.
const tracking = new Map<string, Promise<unknown>>()

/** Answers with the work this save finished, the first time it does, or null. */
export function trackProgress(input: TrackInput, transaction?: Transaction): Promise<string | null> {
  if (transaction) return trackOne(input, transaction)
  const before = tracking.get(input.userId) ?? Promise.resolve()
  const run = before.then(() => trackOne(input, transaction))
  const tail = run.catch(() => undefined)
  tracking.set(input.userId, tail)
  void tail.then(() => {
    if (tracking.get(input.userId) === tail) tracking.delete(input.userId)
  })
  return run
}

async function trackOne(input: TrackInput, transaction?: Transaction): Promise<string | null> {
  const holding = await Holding.findByPk(input.holdingId, {
    attributes: ['id'],
    include: [{ model: Edition, as: 'edition', attributes: ['workId', 'format'] }],
    transaction
  })
  const edition = holding?.get('edition') as Edition | undefined
  if (!edition) return null
  const workId = edition.get('workId') as string
  const kind = edition.get('format') === 'audiobook' ? 'listen' : 'read'
  const at = input.at
  const since = new Date(at.getTime() - SESSION_GAP_MS)

  // Saves don't always get here in the order they were made (three sent together are stored by
  // three connections, and the last made can be the first stored), so a position from just
  // before a sitting belongs to it as much as one from just after.
  const until = new Date(at.getTime() + SESSION_GAP_MS)
  const open = await ReadingSession.findOne({
    where: { userId: input.userId, holdingId: input.holdingId, endedAt: { [Op.gte]: since }, startedAt: { [Op.lte]: until } },
    order: [['endedAt', 'DESC']],
    transaction
  })
  if (open) {
    const started = (open.get('startedAt') as Date).getTime()
    const ended = (open.get('endedAt') as Date).getTime()
    const seconds = open.get('seconds') as number
    if (at.getTime() >= ended) {
      await open.update(
        { endedAt: at, seconds: seconds + Math.round((at.getTime() - ended) / 1000), toFraction: input.fraction, ...(input.device ? { device: input.device } : {}) },
        { transaction }
      )
    } else if (at.getTime() < started) {
      await open.update({ startedAt: at, seconds: seconds + Math.round((started - at.getTime()) / 1000), fromFraction: input.fraction }, { transaction })
    }
  } else {
    await ReadingSession.create(
      { userId: input.userId, holdingId: input.holdingId, kind, device: input.device ?? null, startedAt: at, endedAt: at, seconds: 0, fromFraction: input.fraction, toFraction: input.fraction },
      { transaction }
    )
  }

  const current = await Read.findOne({ where: { userId: input.userId, workId, outcome: 'reading' }, order: [['createdAt', 'DESC']], transaction })
  if (input.finished) {
    let justFinished = !!current
    if (current) await current.update({ outcome: 'finished', finishedAt: at }, { transaction })
    else {
      // A finish with no open read-through counts once, not again on every later save.
      const last = await Read.findOne({ where: { userId: input.userId, workId }, order: [['createdAt', 'DESC']], transaction })
      if (!last || last.get('outcome') !== 'finished') {
        await Read.create({ userId: input.userId, workId, startedAt: at, finishedAt: at, outcome: 'finished', source: 'progress' }, { transaction })
        justFinished = true
      }
    }
    await clearStatus(input.userId, workId, ['want', 'reading', 'paused'], transaction)
    return justFinished ? workId : null
  }
  if (!current) {
    // Starting again after a finish only counts once some real reading has happened, so a
    // stray sync of an old position doesn't open a re-read.
    const last = await Read.findOne({ where: { userId: input.userId, workId }, order: [['createdAt', 'DESC']], transaction })
    if (last && last.get('outcome') === 'finished' && input.fraction > 0.98) return null
    await Read.create({ userId: input.userId, workId, startedAt: at, outcome: 'reading', source: 'progress' }, { transaction })
    await clearStatus(input.userId, workId, ['want'], transaction)
  }
  return null
}

/** Starting or finishing a book replaces a status the person set that no longer fits. */
async function clearStatus(userId: string, workId: string, from: string[], transaction?: Transaction) {
  await WorkUserState.update({ status: null }, { where: { userId, workId, status: { [Op.in]: from } }, transaction })
}

/**
 * Adds reading time a device measured itself (a Kobo reports total minutes spent in a book) to
 * the sitting that ends at `at`. Such devices only sync now and then, so the time between their
 * saves says little about how long someone read.
 */
export async function addMeasuredTime(userId: string, holdingId: string, seconds: number, at: Date, transaction?: Transaction): Promise<void> {
  if (!(seconds > 0)) return
  const session = await ReadingSession.findOne({ where: { userId, holdingId, endedAt: at }, transaction })
  if (!session) return
  const started = new Date(Math.min((session.get('startedAt') as Date).getTime(), at.getTime() - seconds * 1000))
  await session.update({ seconds: Math.max(session.get('seconds') as number, seconds), startedAt: started }, { transaction })
}
