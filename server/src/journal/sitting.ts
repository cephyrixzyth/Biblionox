import { Op } from 'sequelize'
import { UUID } from '../ids.js'
import { Edition, Holding, ReadingSession } from '../model/index.js'
import { JournalInputError } from './service.js'

export const SITTING_MOODS = ['delighted', 'calm', 'amused', 'gripped', 'moved', 'puzzled', 'bored', 'sleepy'] as const

/** A sitting that ended longer ago than this is not the one just closed. */
const JUST_NOW_MS = 10 * 60_000

/** The sitting this person just ended with a copy, or null. */
export async function lastSitting(userId: string, holdingId: unknown) {
  if (typeof holdingId !== 'string' || !UUID.test(holdingId)) throw new JournalInputError('holdingId is needed')
  const s = await ReadingSession.findOne({
    where: { userId, holdingId, endedAt: { [Op.gte]: new Date(Date.now() - JUST_NOW_MS) } },
    order: [['endedAt', 'DESC']],
    include: [{ model: Holding, as: 'holding', attributes: ['id'], include: [{ model: Edition, as: 'edition', attributes: ['pageCount'] }] }]
  })
  if (!s) return null
  const from = s.get('fromFraction') as number | null
  const to = s.get('toFraction') as number | null
  const size = ((s.get('holding') as Holding | undefined)?.get('edition') as Edition | undefined)?.get('pageCount') as number | null | undefined
  const turned = size && from !== null && to !== null && to > from ? Math.round((to - from) * size) || null : null
  return { id: s.get('id'), seconds: s.get('seconds'), fromFraction: from, toFraction: to, pages: (s.get('pages') as number | null) ?? turned, mood: s.get('mood') ?? null }
}

/** Keeps how a sitting felt; false when it isn't this person's. */
export async function setMood(userId: string, id: string, mood: unknown): Promise<boolean> {
  if (mood !== null && !(SITTING_MOODS as readonly unknown[]).includes(mood)) throw new JournalInputError(`mood must be one of ${SITTING_MOODS.join(', ')}, or null`)
  const s = UUID.test(id) ? await ReadingSession.findOne({ where: { id, userId } }) : null
  if (!s) return false
  await s.update({ mood })
  return true
}
