import { randomUUID } from 'node:crypto'
import { Op, type Transaction } from 'sequelize'
import { filterVisibleWorkIds, type Access } from '../auth/access.js'
import { Challenge, Read, Work } from '../model/index.js'
import { UUID } from '../ids.js'
import { profileOf, sharers, socialEnabled } from '../social/people.js'
import { JournalInputError } from './service.js'

const MAX_PROMPTS = 100
const MAX_CARDS = 100

interface Prompt {
  id: string
  text: string
  done: boolean
  workId: string | null
}
const bad = (m: string) => new JournalInputError(m)
const promptsOf = (c: Challenge) => c.get('prompts') as Prompt[]

async function titles(access: Access, workIds: string[]) {
  const visible = workIds.length ? await filterVisibleWorkIds(access, [...new Set(workIds)]) : []
  const works = visible.length ? await Work.findAll({ attributes: ['id', 'title'], where: { id: { [Op.in]: visible } } }) : []
  return new Map(works.map((w) => [w.get('id') as string, w.get('title') as string]))
}

/** How everyone else is getting on with the challenges these cards belong to: only those who share their reading. */
async function together(cards: Challenge[]) {
  const out = new Map<string, { username: string; done: number; total: number }[]>()
  const groups = [...new Set(cards.flatMap((c) => (c.get('groupId') as string | null) ?? []))]
  if (!groups.length || !(await socialEnabled())) return out
  const people = await sharers()
  const theirs = await Challenge.findAll({ attributes: ['userId', 'groupId', 'prompts'], where: { groupId: { [Op.in]: groups }, userId: { [Op.in]: [...people.keys()] } } })
  for (const c of cards) {
    const found = theirs
      .filter((o) => o.get('groupId') === c.get('groupId') && o.get('userId') !== c.get('userId'))
      .map((o) => ({ username: people.get(o.get('userId') as string)!, done: promptsOf(o).filter((p) => p.done).length, total: promptsOf(o).length }))
    out.set(c.get('id') as string, found.sort((a, b) => b.done - a.done || a.username.localeCompare(b.username)))
  }
  return out
}

async function json(access: Access, cards: Challenge[]) {
  const others = await together(cards)
  const names = await titles(access, cards.flatMap((c) => promptsOf(c).flatMap((p) => p.workId ?? [])))
  return cards.map((c) => ({
    id: c.get('id') as string,
    name: c.get('name') as string,
    createdAt: c.get('createdAt'),
    open: !!c.get('openToOthers'),
    others: others.get(c.get('id') as string) ?? [],
    prompts: promptsOf(c).map(({ workId, ...p }) => ({ ...p, book: workId && names.has(workId) ? { id: workId, title: names.get(workId)! } : null }))
  }))
}

export async function listChallenges(userId: string, access: Access) {
  return json(access, await Challenge.findAll({ where: { userId }, order: [['createdAt', 'DESC'], ['id', 'ASC']] }))
}

export async function createChallenge(userId: string, access: Access, input: { name?: unknown; prompts?: unknown }) {
  const name = typeof input.name === 'string' ? input.name.trim().slice(0, 120) : ''
  if (!name) throw bad('Give the challenge a name')
  if (!Array.isArray(input.prompts) || !input.prompts.every((p) => typeof p === 'string')) throw bad('prompts must be a list of texts')
  const texts = (input.prompts as string[]).map((p) => p.trim().slice(0, 200)).filter(Boolean)
  if (!texts.length) throw bad('Write at least one prompt')
  if (texts.length > MAX_PROMPTS) throw bad(`A challenge can have at most ${MAX_PROMPTS} prompts`)
  if ((await Challenge.count({ where: { userId } })) >= MAX_CARDS) throw bad('Remove an old challenge first')
  const card = await Challenge.create({ userId, name, prompts: texts.map((text): Prompt => ({ id: randomUUID(), text, done: false, workId: null })) })
  return (await json(access, [card]))[0]
}

const cardOf = async (userId: string, id: string) => (UUID.test(id) ? Challenge.findOne({ where: { id, userId } }) : null)

/** Ticks one prompt off, with the book that did it or without, or unticks it. Null when it isn't theirs. */
export async function setPrompt(userId: string, access: Access, id: string, promptId: string, input: { done?: unknown; workId?: unknown }) {
  const card = await cardOf(userId, id)
  if (!card || !promptsOf(card).some((p) => p.id === promptId)) return null
  if (typeof input.done !== 'boolean') throw bad('done must be true or false')
  const workId = input.done && input.workId != null ? String(input.workId) : null
  if (workId && (!UUID.test(workId) || !(await titles(access, [workId])).size)) throw bad('Book not found')
  await card.update({ prompts: promptsOf(card).map((p) => (p.id === promptId ? { ...p, done: input.done as boolean, workId } : p)) })
  return (await json(access, [card]))[0]
}

/** Joining in and opening a challenge both show others how far one is, so both need sharing to be on. */
async function mustShare(userId: string) {
  if (!(await socialEnabled()) || !(await profileOf(userId)).share) throw bad('Turn on sharing under Community first')
}

/** Lets others on this server take the challenge on too, or stops offering it. Those who joined keep theirs. */
export async function openChallenge(userId: string, access: Access, id: string, open: unknown) {
  const card = await cardOf(userId, id)
  if (!card) return null
  if (typeof open !== 'boolean') throw bad('open must be true or false')
  if (open) await mustShare(userId)
  await card.update({ openToOthers: open, ...(open && !card.get('groupId') && { groupId: id }) })
  return (await json(access, [card]))[0]
}

/** The challenges other people have opened, that this person hasn't joined. */
export async function openChallenges(userId: string) {
  if (!(await socialEnabled())) return []
  const people = await sharers()
  people.delete(userId)
  if (!people.size) return []
  const mine = await Challenge.findAll({ attributes: ['groupId'], where: { userId, groupId: { [Op.ne]: null } } })
  const joined = new Set(mine.map((c) => c.get('groupId')))
  const seen = new Set<unknown>()
  const cards = await Challenge.findAll({ where: { openToOthers: true, userId: { [Op.in]: [...people.keys()] } }, order: [['createdAt', 'DESC'], ['id', 'ASC']] })
  // Someone who joined may have opened their own card as well: the same challenge is offered once.
  const fresh = cards.filter((c) => !joined.has(c.get('groupId')) && !seen.has(c.get('groupId')) && seen.add(c.get('groupId')))
  return fresh.slice(0, MAX_CARDS).map((c) => ({ id: c.get('id') as string, name: c.get('name') as string, by: people.get(c.get('userId') as string)!, prompts: promptsOf(c).map((p) => p.text) }))
}

/** Takes on a challenge someone opened, as a card of one's own with nothing ticked. Null when it isn't offered. */
export async function joinChallenge(userId: string, access: Access, id: string) {
  const offered = (await openChallenges(userId)).find((c) => c.id === id)
  if (!offered) return null
  await mustShare(userId)
  if ((await Challenge.count({ where: { userId } })) >= MAX_CARDS) throw bad('Remove an old challenge first')
  const from = await Challenge.findByPk(id, { attributes: ['groupId'] })
  const card = await Challenge.create({ userId, name: offered.name, groupId: from!.get('groupId'), prompts: offered.prompts.map((text): Prompt => ({ id: randomUUID(), text, done: false, workId: null })) })
  return (await json(access, [card]))[0]
}

export async function removeChallenge(userId: string, id: string): Promise<boolean> {
  const card = await cardOf(userId, id)
  await card?.destroy()
  return !!card
}

/** Books this person has finished, last finished first, to tick prompts off with. */
export async function finishedBooks(userId: string, access: Access) {
  const reads = await Read.findAll({ attributes: ['workId', 'finishedAt'], where: { userId, outcome: 'finished' }, order: [['finishedAt', 'DESC']] })
  const ids = [...new Set(reads.map((r) => r.get('workId') as string))]
  const names = await titles(access, ids)
  return ids.filter((id) => names.has(id)).map((id) => ({ id, title: names.get(id)! }))
}

/** When books are merged into one, ticks made with the others point at the kept book. */
export async function mergeChallengeBooks(keep: string, drop: string[], transaction: Transaction) {
  const cards = await Challenge.findAll({ where: { [Op.or]: drop.map((id) => ({ prompts: { [Op.like]: `%${id}%` } })) }, transaction })
  for (const card of cards) await card.update({ prompts: promptsOf(card).map((p) => (p.workId && drop.includes(p.workId) ? { ...p, workId: keep } : p)) }, { transaction })
}
