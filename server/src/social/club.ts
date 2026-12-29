import { Op } from 'sequelize'
import { canSeeWork, filterVisibleWorkIds, type Access } from '../auth/access.js'
import { say } from '../i18n/index.js'
import { ReadingGroup, ReadingGroupMember, ReadingGroupPick, ReadingGroupVote, User, Work } from '../model/index.js'
import { publish } from '../notify/index.js'
import { bookLines, usernames } from './people.js'
import { groupFor, startGroup } from './together.js'

/** What a reading group does besides reading: its next meeting, and the vote on its next book. */

const bad = (message: string) => Object.assign(new Error(message), { name: 'BadInput' })
const notFound = () => Object.assign(new Error('Not found'), { name: 'NotFound' })
const MOST_PICKS = 50

export function planOf(group: ReadingGroup) {
  const meetAt = group.get('meetAt') as Date | null
  const meetPlace = (group.get('meetPlace') as string | null) ?? null
  const readTo = (group.get('readTo') as number | null) ?? null
  return meetAt || meetPlace || readTo !== null ? { meetAt: meetAt ? new Date(meetAt).toISOString() : null, meetPlace, readTo } : null
}

/** The group, for someone who has joined it. */
async function joined(access: Access, id: string) {
  const { group, member } = await groupFor(access, id)
  if (!member.get('joinedAt')) throw bad('Join first')
  return group
}

/** Sets the next meeting: when, where, and how far to have read. Null clears a part. */
export async function savePlan(from: User, access: Access, id: string, input: { meetAt?: unknown; meetPlace?: unknown; readTo?: unknown }) {
  const group = await joined(access, id)
  const values: { meetAt?: Date | null; meetPlace?: string | null; readTo?: number | null } = {}
  if (input.meetAt !== undefined) {
    const at = input.meetAt === null ? null : typeof input.meetAt === 'string' ? new Date(input.meetAt) : new Date(NaN)
    if (at && (Number.isNaN(at.getTime()) || at.getUTCFullYear() < 2000 || at.getUTCFullYear() > 2200)) throw bad("That isn't a date")
    values.meetAt = at
  }
  if (input.meetPlace !== undefined) values.meetPlace = typeof input.meetPlace === 'string' ? input.meetPlace.trim().slice(0, 200) || null : null
  if (input.readTo !== undefined) {
    if (input.readTo !== null && !(typeof input.readTo === 'number' && input.readTo > 0 && input.readTo <= 1)) throw bad('readTo must be from 0 to 1')
    values.readTo = input.readTo as number | null
  }
  const before = (group.get('meetAt') as Date | null)?.getTime()
  await group.update(values)
  const after = (group.get('meetAt') as Date | null)?.getTime()
  if (!after || after === before) return
  const workId = group.get('workId') as string
  const others = await ReadingGroupMember.findAll({ where: { groupId: id, userId: { [Op.ne]: access.userId }, joinedAt: { [Op.ne]: null } } })
  const name = (group.get('name') as string | null) ?? ((await Work.findByPk(workId, { attributes: ['title'] }))?.get('title') as string)
  if (others.length)
    await publish({ event: 'social.together', title: say('{name} set the next meeting of {title}', { name: from.get('username') as string, title: name }), userIds: others.map((m) => m.get('userId') as string), workId, link: '#/community' })
}

/** The books put up for the next read that this person may see, most votes first. */
export async function picksOf(groupId: string, access: Access) {
  const rows = await ReadingGroupPick.findAll({ where: { groupId } })
  if (!rows.length) return []
  const books = await bookLines(await filterVisibleWorkIds(access, rows.map((p) => p.get('workId') as string)))
  const votes = await ReadingGroupVote.findAll({ where: { pickId: { [Op.in]: rows.map((p) => p.get('id') as string) } } })
  const names = await usernames([...votes.map((v) => v.get('userId') as string), ...rows.map((p) => p.get('addedBy') as string)])
  return rows
    .flatMap((p) => {
      const work = books.get(p.get('workId') as string)
      if (!work) return []
      const mine = votes.filter((v) => v.get('pickId') === p.get('id') && names.has(v.get('userId') as string))
      return [
        {
          id: p.get('id') as string,
          work,
          by: names.get(p.get('addedBy') as string) ?? null,
          mine: p.get('addedBy') === access.userId,
          votes: mine.length,
          voted: mine.some((v) => v.get('userId') === access.userId),
          voters: mine.map((v) => names.get(v.get('userId') as string)!).sort((a, b) => a.localeCompare(b))
        }
      ]
    })
    .sort((a, b) => b.votes - a.votes || a.work.title.localeCompare(b.work.title))
}

/** Puts a book up for the vote, with the vote of whoever did. */
export async function addPick(access: Access, groupId: string, workId: string) {
  await joined(access, groupId)
  if (!(await canSeeWork(access, workId))) throw notFound()
  if ((await ReadingGroupPick.count({ where: { groupId } })) >= MOST_PICKS) throw bad('That is enough books for one vote')
  const [pick, made] = await ReadingGroupPick.findOrCreate({ where: { groupId, workId }, defaults: { addedBy: access.userId } })
  // Someone else had put it up already: this is a vote for it.
  if (made || pick.get('addedBy') !== access.userId) await ReadingGroupVote.findOrCreate({ where: { pickId: pick.get('id') as string, userId: access.userId } })
}

/** A pick in a group this person has joined, of a book they may see. */
async function pickFor(access: Access, pickId: string) {
  const pick = await ReadingGroupPick.findByPk(pickId)
  if (!pick || !(await canSeeWork(access, pick.get('workId') as string))) throw notFound()
  return { pick, group: await joined(access, pick.get('groupId') as string) }
}

export async function vote(access: Access, pickId: string, on: boolean): Promise<string> {
  const { group } = await pickFor(access, pickId)
  if (on) await ReadingGroupVote.findOrCreate({ where: { pickId, userId: access.userId } })
  else await ReadingGroupVote.destroy({ where: { pickId, userId: access.userId } })
  return group.get('id') as string
}

/** Takes a book out of the vote: the person who put it up may. */
export async function removePick(access: Access, pickId: string): Promise<string> {
  const { pick, group } = await pickFor(access, pickId)
  if (pick.get('addedBy') !== access.userId) throw notFound()
  await pick.destroy()
  return group.get('id') as string
}

/** Starts reading a book from the vote with everyone in the group. The other books go along for next time. */
export async function startPick(from: User, access: Access, pickId: string): Promise<string> {
  const { pick, group } = await pickFor(access, pickId)
  const groupId = group.get('id') as string
  const members = await ReadingGroupMember.findAll({ where: { groupId, userId: { [Op.ne]: access.userId } }, order: [['createdAt', 'ASC']] })
  // Accounts turned off since are left out rather than stopping everyone else.
  const active = await usernames(members.map((m) => m.get('userId') as string))
  const next = await startGroup(from, access, { workId: pick.get('workId') as string, name: group.get('name') as string | null, userIds: [...active.keys()] })
  await pick.destroy()
  await ReadingGroupPick.update({ groupId: next }, { where: { groupId } })
  return next
}
