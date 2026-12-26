import { Op } from 'sequelize'
import { canSeeWork, filterVisibleWorkIds, type Access } from '../auth/access.js'
import { Recommendation, User, Work } from '../model/index.js'
import { publish } from '../notify/index.js'
import { bookLines, usernames } from './people.js'
import { say } from '../i18n/index.js'

const bad = (message: string) => Object.assign(new Error(message), { name: 'BadInput' })

/**
 * Recommends a book to other people on this server. Each of them is told, unless they may not
 * see the book: then it is kept but never shown to them, and the sender isn't told, so a
 * recommendation can't be used to find out what someone else's limits are.
 */
export async function recommend(from: User, access: Access, input: { workId: string; toUserIds: string[]; note?: string | null }) {
  const fromUserId = from.get('id') as string
  if (!(await canSeeWork(access, input.workId))) throw Object.assign(new Error('Not found'), { name: 'NotFound' })
  const to = [...new Set(input.toUserIds)].filter((id) => id !== fromUserId)
  if (!to.length) throw bad('Choose someone to recommend it to')
  if (to.length > 50) throw bad('That is too many people at once')
  const people = await User.findAll({ where: { id: { [Op.in]: to }, disabled: false } })
  if (people.length !== to.length) throw bad("One of those people isn't on this server")
  const note = input.note?.trim().slice(0, 1000) || null
  const title = ((await Work.findByPk(input.workId, { attributes: ['title'] }))?.get('title') as string) ?? ''

  for (const person of people) {
    const toUserId = person.get('id') as string
    const where = { fromUserId, toUserId, workId: input.workId }
    const existing = await Recommendation.findOne({ where })
    // Recommending the same book again changes the note; it doesn't tell them twice.
    if (existing) {
      await existing.update({ note })
      continue
    }
    await Recommendation.create({ ...where, note })
    // publish leaves out anyone who may not see the book, kids mode included.
    await publish({ event: 'social.recommendation', title: say('{name} recommends {title}', { name: from.get('username') as string, title: title as string }), body: note, userIds: [toUserId], workId: input.workId, link: `#/work/${input.workId}` })
  }
  return to.length
}

/** Books recommended to this person that they may see and haven't put away, and the ones they sent. */
export async function recommendations(access: Access) {
  const [received, sent] = await Promise.all([
    Recommendation.findAll({ where: { toUserId: access.userId, dismissedAt: null }, order: [['createdAt', 'DESC']], limit: 200 }),
    Recommendation.findAll({ where: { fromUserId: access.userId }, order: [['createdAt', 'DESC']], limit: 200 })
  ])
  const all = [...received, ...sent]
  const visible = new Set(await filterVisibleWorkIds(access, [...new Set(all.map((r) => r.get('workId') as string))]))
  const books = await bookLines([...visible])
  const names = await usernames(all.flatMap((r) => [r.get('fromUserId') as string, r.get('toUserId') as string]))
  const line = (r: Recommendation, who: 'fromUserId' | 'toUserId') => ({
    id: r.get('id') as string,
    username: names.get(r.get(who) as string) ?? null,
    note: r.get('note') as string | null,
    at: r.get('createdAt') as Date,
    work: books.get(r.get('workId') as string)
  })
  return {
    received: received.map((r) => line(r, 'fromUserId')).filter((r) => r.work && r.username),
    sent: sent.map((r) => line(r, 'toUserId')).filter((r) => r.work && r.username)
  }
}

/** The person it was for puts it away; the person who sent it takes it back. */
export async function removeRecommendation(userId: string, id: string): Promise<boolean> {
  const row = await Recommendation.findOne({ where: { id, [Op.or]: [{ toUserId: userId }, { fromUserId: userId }] } })
  if (!row) return false
  if (row.get('fromUserId') === userId) await row.destroy()
  else await row.update({ dismissedAt: new Date() })
  return true
}
