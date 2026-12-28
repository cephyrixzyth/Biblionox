import { createHash } from 'node:crypto'
import { Op } from 'sequelize'
import { filterVisibleWorkIds, type Access } from '../auth/access.js'
import { dayKey } from '../journal/stats.js'
import { Annotation } from '../model/index.js'

/** Shorter than this is a word someone marked to look up, not a line worth meeting again. */
const MIN_LENGTH = 20

const mine = (userId: string) => ({ userId, kind: 'highlight', deletedAt: null, skipDaily: false, text: { [Op.ne]: null } })

/**
 * One of this person's highlights for today. The choice goes by a hash of the person, the day and
 * each highlight, so it holds all day; highlights made today wait until tomorrow, so marking
 * something new doesn't swap it. Only books they may see now; marks with no book here are theirs
 * to see when nothing limits which books they get.
 */
export async function highlightOfTheDay(userId: string, access: Access, tz: string, now = new Date()): Promise<Annotation | null> {
  const rows = await Annotation.findAll({ attributes: ['id', 'workId', 'createdAt'], where: mine(userId) })
  if (!rows.length) return null
  const visible = new Set(await filterVisibleWorkIds(access, [...new Set(rows.map((r) => r.get('workId') as string | null).filter((w): w is string => !!w))]))
  const allowed = rows.filter((r) => (r.get('workId') ? visible.has(r.get('workId') as string) : access.unrestricted))
  const today = dayKey(now, tz)
  const earlier = allowed.filter((r) => dayKey(r.get('createdAt') as Date, tz) < today)
  const ranked = (earlier.length ? earlier : allowed)
    .map((r) => ({ id: r.get('id') as string, rank: createHash('sha256').update(`${userId}:${today}:${r.get('id') as string}`).digest('hex') }))
    .sort((a, b) => (a.rank < b.rank ? -1 : 1))
  // Looked at a few at a time: nearly always the first is long enough.
  for (let i = 0; i < ranked.length; i += 50) {
    const ids = ranked.slice(i, i + 50).map((r) => r.id)
    const found = new Map((await Annotation.findAll({ where: { id: { [Op.in]: ids } } })).map((a) => [a.get('id') as string, a]))
    for (const id of ids) {
      const a = found.get(id)
      if (a && ((a.get('text') as string | null)?.trim().length ?? 0) >= MIN_LENGTH) return a
    }
  }
  return null
}

export async function hasHighlights(userId: string): Promise<boolean> {
  return (await Annotation.count({ where: mine(userId) })) > 0
}

/** Leaves a highlight out from now on. False when it isn't this person's. */
export async function skipDaily(userId: string, id: string): Promise<boolean> {
  // The highlight itself hasn't changed, so devices aren't told to fetch it again.
  const [n] = await Annotation.update({ skipDaily: true }, { where: { id, userId, deletedAt: null }, silent: true })
  return n > 0
}
