import { Op, UniqueConstraintError } from 'sequelize'
import { accessFor, canSeeWork, type Access } from '../auth/access.js'
import { UUID } from '../ids.js'
import { Achievement, Read, SocialComment, SocialLike, User, WorkUserState } from '../model/index.js'
import { publish } from '../notify/index.js'
import { sharers, usernames } from './people.js'
import { say } from '../i18n/index.js'

const bad = (message: string) => Object.assign(new Error(message), { name: 'BadInput' })
const notFound = () => Object.assign(new Error('Not found'), { name: 'NotFound' })

/**
 * Likes and comments hang on lines of the activity list. The list has no rows of its own (it is
 * read live from the journal), so each line is named by a key made from the row behind it:
 * a read that was started or finished, a rating or review, or the achievements one person
 * earned at one moment.
 */
export const itemKeys = {
  started: (readId: string) => `started:${readId}`,
  finished: (readId: string) => `finished:${readId}`,
  review: (stateId: string) => `review:${stateId}`,
  achievements: (userId: string, at: Date) => `achievements:${userId}:${at.getTime()}`
}

export interface VisibleItem {
  key: string
  ownerId: string
  workId: string | null
}

/**
 * The line a key names, if the person asking may see it right now, by the same rules as the
 * activity list: its owner shares their reading, hasn't marked the book private, and the person
 * asking may see the book. Anything else is null, with no word on which rule it was, so a like
 * or comment can't be used to probe for what is hidden.
 */
export async function visibleItem(access: Access, key: string): Promise<VisibleItem | null> {
  const [kind, a, b, ...rest] = key.split(':')
  if (rest.length || !a || !UUID.test(a)) return null
  let ownerId: string
  let workId: string | null = null
  if (kind === 'started' || kind === 'finished') {
    if (b !== undefined) return null
    const read = await Read.findByPk(a)
    if (!read || !read.get(kind === 'started' ? 'startedAt' : 'finishedAt')) return null
    if (kind === 'finished' && read.get('outcome') !== 'finished') return null
    ownerId = read.get('userId') as string
    workId = read.get('workId') as string
  } else if (kind === 'review') {
    if (b !== undefined) return null
    const state = await WorkUserState.findByPk(a)
    if (!state || (state.get('rating') == null && state.get('review') == null)) return null
    ownerId = state.get('userId') as string
    workId = state.get('workId') as string
  } else if (kind === 'achievements') {
    if (!b || !/^\d{1,14}$/.test(b)) return null
    if (!(await Achievement.count({ where: { userId: a, earnedAt: new Date(Number(b)) } }))) return null
    ownerId = a
  } else return null

  if (!(await sharers()).has(ownerId)) return null
  if (workId) {
    if (!(await canSeeWork(access, workId))) return null
    if (await WorkUserState.count({ where: { userId: ownerId, workId, private: true } })) return null
  }
  return { key, ownerId, workId }
}

async function need(access: Access, key: string): Promise<VisibleItem> {
  const item = await visibleItem(access, key)
  if (!item) throw notFound()
  return item
}

export interface Reactions {
  likes: number
  liked: boolean
  /** Who liked it, the person asking left out, up to ten names. */
  likedBy: string[]
  comments: number
}

/** Like and comment counts for lines already known to be visible to this person. */
export async function reactionsFor(viewerId: string, keys: string[]): Promise<Map<string, Reactions>> {
  const out = new Map<string, Reactions>(keys.map((k) => [k, { likes: 0, liked: false, likedBy: [], comments: 0 }]))
  if (!keys.length) return out
  const where = { itemKey: { [Op.in]: keys } }
  const [likes, comments] = await Promise.all([
    SocialLike.findAll({ where, attributes: ['itemKey', 'userId'], order: [['createdAt', 'ASC']] }),
    SocialComment.findAll({ where, attributes: ['itemKey', 'userId'] })
  ])
  // People whose account was turned off drop out of the counts along with their names.
  const names = await usernames([...likes, ...comments].map((r) => r.get('userId') as string))
  for (const l of likes) {
    const r = out.get(l.get('itemKey') as string)
    const userId = l.get('userId') as string
    if (!r || !names.has(userId)) continue
    r.likes++
    if (userId === viewerId) r.liked = true
    else if (r.likedBy.length < 10) r.likedBy.push(names.get(userId)!)
  }
  for (const c of comments) {
    const r = out.get(c.get('itemKey') as string)
    if (r && names.has(c.get('userId') as string)) r.comments++
  }
  return out
}

export async function like(from: User, access: Access, key: string): Promise<Reactions> {
  const item = await need(access, key)
  const userId = from.get('id') as string
  let added = false
  if (!(await SocialLike.count({ where: { itemKey: key, userId } }))) {
    try {
      await SocialLike.create({ itemKey: key, ownerId: item.ownerId, userId })
      added = true
    } catch (err) {
      // Two clicks at once: the other one made the row.
      if (!(err instanceof UniqueConstraintError)) throw err
    }
  }
  if (added && item.ownerId !== userId) {
    await publish({ event: 'social.like', title: say('{name} liked your activity', { name: from.get('username') as string }), userIds: [item.ownerId], workId: item.workId ?? undefined, link: '#/community' })
  }
  return (await reactionsFor(userId, [key])).get(key)!
}

/** Taking a like back needs no check: it only ever removes the person's own. */
export async function unlike(userId: string, key: string): Promise<void> {
  await SocialLike.destroy({ where: { itemKey: key.slice(0, 120), userId } })
}

export interface CommentLine {
  id: string
  userId: string
  username: string
  mine: boolean
  text: string
  at: Date
  /** When its writer last changed it. */
  editedAt: Date | null
  /** The comment this one answers, when that is still there, and who wrote it. */
  replyTo: { id: string; username: string; mine: boolean } | null
  /** Its writer, the person whose activity it is on, and admins can remove it. */
  canRemove: boolean
}

/** Comments on a line, oldest first, with the answers to each one right after it. */
export async function comments(access: Access, key: string, admin = false): Promise<CommentLine[]> {
  const item = await need(access, key)
  const rows = await SocialComment.findAll({ where: { itemKey: key }, order: [['createdAt', 'ASC']], limit: 500 })
  const names = await usernames(rows.map((r) => r.get('userId') as string))
  const shown = rows.filter((r) => names.has(r.get('userId') as string))
  const byId = new Map(shown.map((r) => [r.get('id') as string, r]))
  const parentOf = (r: SocialComment) => byId.get((r.get('parentId') as string | null) ?? '')
  // An answer to an answer goes under the comment that started it, so there is one step in, not many.
  const threads = new Map<string, SocialComment[]>()
  for (const r of shown) {
    let top = r
    for (let up = parentOf(top); up; up = parentOf(top)) top = up
    const id = top.get('id') as string
    threads.set(id, [...(threads.get(id) ?? []), r])
  }
  return [...threads.values()].flat().map((r) => {
    const userId = r.get('userId') as string
    const mine = userId === access.userId
    const up = parentOf(r)
    const upId = up?.get('userId') as string
    return {
      id: r.get('id') as string,
      userId,
      username: names.get(userId)!,
      mine,
      text: r.get('text') as string,
      at: r.get('createdAt') as Date,
      editedAt: (r.get('editedAt') as Date | null) ?? null,
      replyTo: up ? { id: up.get('id') as string, username: names.get(upId)!, mine: upId === access.userId } : null,
      canRemove: mine || admin || item.ownerId === access.userId
    }
  })
}

function commentText(input: unknown): string {
  const text = typeof input === 'string' ? input.trim() : ''
  if (!text) throw bad('Write something first')
  if (text.length > 2000) throw bad('That comment is too long')
  return text
}

/** The person whose comment was answered, if they can still see the line it is on. */
async function answeredReader(userId: string, key: string): Promise<string | null> {
  const user = await User.findByPk(userId)
  if (!user || user.get('disabled') || user.get('kidsMode')) return null
  return (await visibleItem(await accessFor(user), key)) ? userId : null
}

export async function addComment(from: User, access: Access, key: string, input: unknown, replyTo?: unknown): Promise<CommentLine> {
  const item = await need(access, key)
  const text = commentText(input)
  const userId = from.get('id') as string
  const name = from.get('username') as string
  let answered: SocialComment | null = null
  if (replyTo != null) {
    answered = typeof replyTo === 'string' && UUID.test(replyTo) ? await SocialComment.findOne({ where: { id: replyTo, itemKey: key } }) : null
    if (!answered) throw bad('The comment you are answering is gone')
  }
  const answeredId = (answered?.get('userId') as string | undefined) ?? null
  const row = await SocialComment.create({ itemKey: key, ownerId: item.ownerId, userId, text, parentId: answered?.get('id') ?? null })
  const news = { event: 'social.comment' as const, body: text.slice(0, 300), workId: item.workId ?? undefined, link: '#/community' }
  const replied = answeredId && answeredId !== userId ? await answeredReader(answeredId, key) : null
  if (replied) await publish({ ...news, title: say('{name} replied to your comment', { name }), userIds: [replied] })
  // The owner hears of every comment on their activity, once.
  if (item.ownerId !== userId && item.ownerId !== replied) await publish({ ...news, title: say('{name} commented on your activity', { name }), userIds: [item.ownerId] })
  return {
    id: row.get('id') as string,
    userId,
    username: name,
    mine: true,
    text,
    at: row.get('createdAt') as Date,
    editedAt: null,
    replyTo: answered && answeredId ? { id: answered.get('id') as string, username: (await usernames([answeredId])).get(answeredId) ?? '', mine: answeredId === userId } : null,
    canRemove: true
  }
}

/** Only its writer can change a comment, and only while they can still see the line it is on. Nobody is told again. */
export async function editComment(from: User, access: Access, id: string, input: unknown): Promise<CommentLine> {
  const userId = from.get('id') as string
  const row = await SocialComment.findByPk(id)
  if (!row || row.get('userId') !== userId) throw notFound()
  await need(access, row.get('itemKey') as string)
  const text = commentText(input)
  if (text !== row.get('text')) await row.update({ text, editedAt: new Date() })
  return (await comments(access, row.get('itemKey') as string)).find((c) => c.id === id)!
}

export async function removeComment(userId: string, id: string, admin = false): Promise<boolean> {
  const row = await SocialComment.findByPk(id)
  if (!row || !(admin || row.get('userId') === userId || row.get('ownerId') === userId)) return false
  // Answers to it now answer what it answered, so they stay in the same thread.
  await SocialComment.update({ parentId: row.get('parentId') ?? null }, { where: { parentId: id } })
  await row.destroy()
  return true
}
