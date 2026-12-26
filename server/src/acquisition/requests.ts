import type { MetadataCandidate } from '@biblionox/sdk'
import { Op, type Sequelize } from 'sequelize'
import { BookRequest, Setting, User, WantedItem, type AcquireFormat } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { notify } from './engine.js'
import { normalise } from './release.js'
import { findOrCreateWork, hasLocalCopy, loadWork, want } from './wanted.js'
import { say } from '../i18n/index.js'

export const QUOTA_SETTING = 'requests.quota'
export const AUTO_APPROVE_SETTING = 'requests.autoApprove'
export const DEFAULT_QUOTA = { limit: 10, days: 7 }
export const DEFAULT_AUTO_APPROVE = ['admin', 'user']

async function json<T>(key: string, fallback: T): Promise<T> {
  const raw = (await Setting.findByPk(key))?.get('value') as string | undefined
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

/** The request quota for one user: their own if an admin set one, otherwise everyone's. */
export async function quotaFor(userId: string) {
  return json(`${QUOTA_SETTING}.user:${userId}`, await json(QUOTA_SETTING, DEFAULT_QUOTA))
}

export async function quotaUsage(userId: string) {
  const quota = await quotaFor(userId)
  const since = new Date(Date.now() - quota.days * 86_400_000)
  const used = await BookRequest.count({ where: { userId, createdAt: { [Op.gte]: since }, status: { [Op.ne]: 'declined' } } })
  return { ...quota, used, left: Math.max(0, quota.limit - used) }
}

export async function autoApproveRoles(): Promise<string[]> {
  return json(AUTO_APPROVE_SETTING, DEFAULT_AUTO_APPROVE)
}

export interface RequestInput {
  title: string
  author?: string
  isbn?: string
  format: AcquireFormat
  candidate?: MetadataCandidate | null
  note?: string
}

export interface Decided {
  request: BookRequest
  /** Set when the request was approved and its book should be searched for now. */
  searchWantedId: string | null
}

/**
 * Files a request. Admins skip the quota. Roles on the auto-approve list are approved at once;
 * other requests wait for an admin.
 */
export async function createRequest(sequelize: Sequelize, host: PluginHost | undefined, user: User, input: RequestInput): Promise<Decided> {
  const title = input.title?.trim() || input.candidate?.title?.trim()
  if (!title) throw new Error('A title is needed')
  if (!['ebook', 'audiobook', 'comic'].includes(input.format)) throw new Error('Choose ebook, audiobook or comic')
  const userId = user.get('id') as string
  const role = user.get('role') as string
  if (role === 'guest') throw new Error('Guests cannot make requests')
  const author = input.author?.trim() || input.candidate?.authors?.[0]
  const isbn = input.isbn?.replace(/[^0-9Xx]/g, '') || input.candidate?.isbn || undefined

  const mine = await BookRequest.findAll({ where: { userId, format: input.format, status: { [Op.in]: ['pending', 'approved', 'downloading'] } } })
  const same = mine.find((r) => normalise(r.get('title') as string) === normalise(title))
  if (same) return { request: same, searchWantedId: null }

  if (role !== 'admin') {
    const usage = await quotaUsage(userId)
    if (usage.left <= 0) throw new Error(`You have used all ${usage.limit} requests for the last ${usage.days} days`)
  }
  const request = await BookRequest.create({ userId, title, author: author ?? null, isbn: isbn ?? null, format: input.format, candidate: input.candidate ?? null, note: input.note?.trim() || null, status: 'pending' })
  if ((await autoApproveRoles()).includes(role)) return approveRequest(sequelize, host, request.get('id') as string, null)
  await notify(host, { event: 'request.new', title: say('New book request'), body: say('{name} asked for {book} ({format}).', { name: user.get('username') as string, book: author ? say('{title} by {author}', { title, author }) : title, format: say(input.format) }), link: '#/requests' })
  return { request, searchWantedId: null }
}

/** Approves a request: the book joins the wanted list (added to the catalogue first when new). */
export async function approveRequest(sequelize: Sequelize, host: PluginHost | undefined, id: string, deciderId: string | null, options: { libraryId?: string; profileId?: string } = {}): Promise<Decided> {
  const request = await BookRequest.findByPk(id)
  if (!request) throw new Error('Request not found')
  if (!['pending', 'failed', 'declined'].includes(request.get('status') as string)) return { request, searchWantedId: null }
  const c = request.get('candidate') as MetadataCandidate | null
  const format = request.get('format') as AcquireFormat
  const { work } = await findOrCreateWork(sequelize, {
    title: (request.get('title') as string) ?? c?.title,
    authors: c?.authors?.length ? c.authors : request.get('author') ? [request.get('author') as string] : [],
    isbn: (request.get('isbn') as string) ?? c?.isbn,
    series: c?.series?.[0],
    publishedDate: c?.publishedDate,
    description: c?.description,
    language: c?.language,
    externalIds: c?.externalIds
  })
  const loaded = await loadWork(work.get('id') as string)
  const wanted = await want({
    workId: work.get('id') as string,
    format,
    libraryId: options.libraryId ?? null,
    profileId: options.profileId ?? null,
    releaseDate: c?.publishedDate && /^\d{4}-\d{2}-\d{2}/.test(c.publishedDate) ? c.publishedDate.slice(0, 10) : null,
    requestId: id
  })
  const available = loaded ? hasLocalCopy(loaded, format) : false
  request.set({ status: available ? 'available' : 'approved', decidedBy: deciderId, decidedAt: new Date(), workId: work.get('id'), wantedId: wanted.get('id') })
  await request.save()
  const requester = [request.get('userId') as string]
  if (available) await notify(host, { event: 'request.ready', userIds: requester, title: say('Requested book ready'), body: say('{title} is already in the library.', { title: request.get('title') as string }), link: `#/work/${work.get('id')}` })
  else if (deciderId) await notify(host, { event: 'request.approved', userIds: requester, title: say('Book request approved'), body: say('{title} will be added when it is found.', { title: request.get('title') as string }), link: '#/requests' })
  return { request, searchWantedId: !available && wanted.get('status') === 'wanted' ? (wanted.get('id') as string) : null }
}

export async function declineRequest(host: PluginHost | undefined, id: string, deciderId: string, reply?: string) {
  const request = await BookRequest.findByPk(id)
  if (!request) throw new Error('Request not found')
  if (['available', 'declined'].includes(request.get('status') as string)) throw new Error(`This request is already ${request.get('status')}`)
  request.set({ status: 'declined', reply: reply?.trim() || null, decidedBy: deciderId, decidedAt: new Date() })
  await request.save()
  // A wanted item made only for this request stops being searched for.
  const wantedId = request.get('wantedId') as string | null
  if (wantedId) await WantedItem.update({ status: 'ignored' }, { where: { id: wantedId, requestId: id, followId: null, status: { [Op.in]: ['wanted', 'upcoming'] } } })
  await notify(host, { event: 'request.declined', userIds: [request.get('userId') as string], title: say('Book request declined'), body: `${request.get('title')}${reply ? `: ${reply}` : ''}`, link: '#/requests' })
  return request
}

export async function requestJson(r: BookRequest) {
  const user = await User.findByPk(r.get('userId') as string, { attributes: ['username'] })
  return {
    id: r.get('id'),
    userId: r.get('userId'),
    username: user?.get('username') ?? null,
    title: r.get('title'),
    author: r.get('author') ?? null,
    isbn: r.get('isbn') ?? null,
    format: r.get('format'),
    candidate: r.get('candidate'),
    status: r.get('status'),
    note: r.get('note') ?? null,
    reply: r.get('reply') ?? null,
    workId: r.get('workId') ?? null,
    wantedId: r.get('wantedId') ?? null,
    decidedAt: r.get('decidedAt') ?? null,
    createdAt: r.get('createdAt')
  }
}
