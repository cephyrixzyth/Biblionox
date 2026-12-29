import { Op } from 'sequelize'
import { canSeeWork, filterVisibleWorkIds, type Access } from '../auth/access.js'
import { ReadingGroup, ReadingGroupMember, ReadingGroupNote, ReadingGroupVote, Recommendation, SocialComment, SocialFollow, SocialLike, User, Work } from '../model/index.js'
import { publish } from '../notify/index.js'
import { picksOf, planOf } from './club.js'
import { bookLines, placeIn, usernames } from './people.js'
import { say } from '../i18n/index.js'

const bad = (message: string) => Object.assign(new Error(message), { name: 'BadInput' })
const notFound = () => Object.assign(new Error('Not found'), { name: 'NotFound' })

/**
 * Reading together: a few people read the same book, see how far each other has got, and leave
 * notes pinned to a place in it. A note stays shut for anyone who hasn't read that far, so
 * nobody is spoiled by a faster reader.
 *
 * Being invited shows nothing about a person. Their place in the book is only shown once they
 * join, and a group about a book they may not see never appears for them.
 */

async function invite(group: ReadingGroup, from: User, userIds: string[]) {
  const groupId = group.get('id') as string
  const workId = group.get('workId') as string
  const fromId = from.get('id') as string
  const ids = [...new Set(userIds)].filter((id) => id !== fromId)
  if (ids.length > 30) throw bad('That is too many people at once')
  const people = ids.length ? await User.findAll({ where: { id: { [Op.in]: ids }, disabled: false } }) : []
  if (people.length !== ids.length) throw bad("One of those people isn't on this server")
  const title = ((await Work.findByPk(workId, { attributes: ['title'] }))?.get('title') as string) ?? ''
  // In the order asked for, which is the order they are then listed in.
  for (const person of ids.map((id) => people.find((p) => p.get('id') === id)!)) {
    const userId = person.get('id') as string
    if (await ReadingGroupMember.findOne({ where: { groupId, userId } })) continue
    await ReadingGroupMember.create({ groupId, userId, invitedBy: fromId, joinedAt: null })
    await publish({ event: 'social.together', title: say('{name} invites you to read {title} together', { name: from.get('username') as string, title: title as string }), userIds: [userId], workId, link: '#/community' })
  }
}

export async function startGroup(from: User, access: Access, input: { workId: string; name?: string | null; userIds: string[] }) {
  if (!(await canSeeWork(access, input.workId))) throw notFound()
  const userId = from.get('id') as string
  const group = await ReadingGroup.create({ workId: input.workId, name: input.name?.trim().slice(0, 120) || null, createdBy: userId })
  await ReadingGroupMember.create({ groupId: group.get('id'), userId, invitedBy: null, joinedAt: new Date() })
  await invite(group, from, input.userIds)
  return group.get('id') as string
}

/** The group, if this person is in it (or invited) and may see its book. */
export async function groupFor(access: Access, id: string) {
  const member = await ReadingGroupMember.findOne({ where: { groupId: id, userId: access.userId } })
  const group = member ? await ReadingGroup.findByPk(id) : null
  if (!group || !member || !(await canSeeWork(access, group.get('workId') as string))) throw notFound()
  return { group, member }
}

export async function inviteMore(from: User, access: Access, id: string, userIds: string[]) {
  const { group, member } = await groupFor(access, id)
  if (!member.get('joinedAt')) throw bad('Join first')
  await invite(group, from, userIds)
}

export async function join(access: Access, id: string) {
  const { member } = await groupFor(access, id)
  if (!member.get('joinedAt')) await member.update({ joinedAt: new Date() })
}

/** Leaves, or turns the invitation down. The group goes when its last member does. */
export async function leave(access: Access, id: string) {
  const member = await ReadingGroupMember.findOne({ where: { groupId: id, userId: access.userId } })
  if (!member) throw notFound()
  await member.destroy()
  if (!(await ReadingGroupMember.count({ where: { groupId: id, joinedAt: { [Op.ne]: null } } }))) await ReadingGroup.destroy({ where: { id } })
}

export async function endGroup(user: User, id: string) {
  const group = await ReadingGroup.findByPk(id)
  const mayEnd = group && (group.get('createdBy') === user.get('id') || (user.get('role') === 'admin' && !user.get('kidsMode')))
  if (!group || !mayEnd) throw notFound()
  await group.destroy()
}

async function membersOf(group: ReadingGroup, me: string) {
  const rows = await ReadingGroupMember.findAll({ where: { groupId: group.get('id') }, order: [['createdAt', 'ASC']] })
  const names = await usernames(rows.map((m) => m.get('userId') as string))
  // People invited together were added in the same moment: by name then, so the order holds still.
  rows.sort((a, b) => (a.get('createdAt') as Date).getTime() - (b.get('createdAt') as Date).getTime() || (names.get(a.get('userId') as string) ?? '').localeCompare(names.get(b.get('userId') as string) ?? ''))
  const out = []
  for (const m of rows) {
    const userId = m.get('userId') as string
    const username = names.get(userId)
    if (!username) continue
    const joined = !!m.get('joinedAt')
    out.push({ userId, username, me: userId === me, joined, ...(joined ? await placeIn(userId, group.get('workId') as string) : { fraction: null, finished: false }) })
  }
  return out
}

/** The groups this person is in or invited to, newest first. */
export async function groups(access: Access) {
  const mine = await ReadingGroupMember.findAll({ where: { userId: access.userId } })
  if (!mine.length) return []
  const rows = await ReadingGroup.findAll({ where: { id: { [Op.in]: mine.map((m) => m.get('groupId') as string) } }, order: [['createdAt', 'DESC']] })
  const visible = new Set(await filterVisibleWorkIds(access, [...new Set(rows.map((g) => g.get('workId') as string))]))
  const books = await bookLines([...visible])
  const out = []
  for (const g of rows) {
    const work = books.get(g.get('workId') as string)
    if (!work) continue
    const members = await membersOf(g, access.userId)
    out.push({
      id: g.get('id') as string,
      name: g.get('name') as string | null,
      work,
      createdAt: g.get('createdAt') as Date,
      mine: g.get('createdBy') === access.userId,
      joined: !!members.find((m) => m.me)?.joined,
      members,
      plan: planOf(g),
      notes: await ReadingGroupNote.count({ where: { groupId: g.get('id') } })
    })
  }
  return out
}

/** One group with its notes in book order. Notes past the reader's own place come without their words. */
export async function groupDetail(access: Access, id: string) {
  const { group, member } = await groupFor(access, id)
  const workId = group.get('workId') as string
  const members = await membersOf(group, access.userId)
  const joined = !!member.get('joinedAt')
  const place = await placeIn(access.userId, workId)
  const notes = joined ? await ReadingGroupNote.findAll({ where: { groupId: id }, order: [['fraction', 'ASC'], ['createdAt', 'ASC']], limit: 2000 }) : []
  const names = await usernames(notes.map((n) => n.get('userId') as string))
  return {
    id,
    name: group.get('name') as string | null,
    work: (await bookLines([workId])).get(workId)!,
    createdAt: group.get('createdAt') as Date,
    mine: group.get('createdBy') === access.userId,
    joined,
    members,
    place,
    plan: planOf(group),
    picks: joined ? await picksOf(id, access) : [],
    notes: notes.map((n) => {
      const own = n.get('userId') === access.userId
      const fraction = n.get('fraction') as number
      // A little slack, so a note written "here" opens for someone on the same page.
      const open = own || place.finished || fraction <= place.fraction + 0.005
      return { id: n.get('id') as string, username: names.get(n.get('userId') as string) ?? null, mine: own, fraction, at: n.get('createdAt') as Date, locked: !open, text: open ? (n.get('text') as string) : null }
    })
  }
}

export async function addNote(access: Access, id: string, input: { text: unknown; fraction?: unknown }) {
  const { group, member } = await groupFor(access, id)
  if (!member.get('joinedAt')) throw bad('Join first')
  const text = typeof input.text === 'string' ? input.text.trim().slice(0, 5000) : ''
  if (!text) throw bad('Write something first')
  let fraction: number
  if (input.fraction === undefined || input.fraction === null) fraction = (await placeIn(access.userId, group.get('workId') as string)).fraction
  else {
    fraction = Number(input.fraction)
    if (!(fraction >= 0 && fraction <= 1)) throw bad('fraction must be from 0 to 1')
  }
  const note = await ReadingGroupNote.create({ groupId: id, userId: access.userId, fraction, text })
  return note.get('id') as string
}

export async function removeNote(userId: string, noteId: string): Promise<boolean> {
  return (await ReadingGroupNote.destroy({ where: { id: noteId, userId } })) > 0
}

/** Clears what a deleted account leaves in tables the database doesn't tidy by itself. */
export async function forgetPerson(userId: string) {
  await SocialFollow.destroy({ where: { followeeId: userId } })
  await SocialLike.destroy({ where: { ownerId: userId } })
  await SocialComment.destroy({ where: { ownerId: userId } })
  await Recommendation.destroy({ where: { toUserId: userId } })
  await ReadingGroupNote.destroy({ where: { userId } })
  await ReadingGroupVote.destroy({ where: { userId } })
  const memberships = await ReadingGroupMember.findAll({ where: { userId } })
  await ReadingGroupMember.destroy({ where: { userId } })
  for (const m of memberships) {
    const groupId = m.get('groupId') as string
    if (!(await ReadingGroupMember.count({ where: { groupId, joinedAt: { [Op.ne]: null } } }))) await ReadingGroup.destroy({ where: { id: groupId } })
  }
}
