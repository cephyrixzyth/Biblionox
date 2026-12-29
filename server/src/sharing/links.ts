import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import path from 'node:path'
import express, { type Request, type Response, type Router } from 'express'
import { Op } from 'sequelize'
import { record } from '../activity/log.js'
import { shelfQuery } from '../api/shelves.js'
import { adminOnly, memberOnly, publicUrl, wrap } from '../api/util.js'
import { accessFor, canSeeHolding, canSeeWork, requestAccess, type Access } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { isChild } from '../family/limits.js'
import { UUID } from '../ids.js'
import { sizedCover, workCover } from '../library/covers.js'
import { Contributor, Edition, File, Holding, ReadingShelf, Setting, ShareLink, User, Work, WorkContributor } from '../model/index.js'
import { sha256 } from '../sync/devices.js'
import { sendFile } from '../sync/opds.js'
import { profileBooks, profileOf, profileShows, readProfile, type Profile, type ProfileBooks } from './profile.js'

/**
 * Links that show a book, a shelf or someone's own reading to people without an account. Nothing is public until an admin
 * allows links and someone makes one. A link shows only what the person who made it may see, asked
 * again on every visit, so it ends when they lose the book, their account, or the permission.
 */

const SETTING = 'share.links'
const MOST_DAYS = 365
const PAGE = 60

interface ShareSettings {
  /** Whether members and admins may make links. Off also stops every link there is. */
  enabled: boolean
  /** Whether a link may offer the book's files. */
  downloads: boolean
}
const DEFAULTS: ShareSettings = { enabled: false, downloads: false }

const bad = (message: string) => Object.assign(new Error(message), { name: 'BadInput' })
const missing = () => Object.assign(new Error('Not found'), { name: 'NotFound' })

export async function shareSettings(): Promise<ShareSettings> {
  const row = await Setting.findByPk(SETTING)
  try {
    return { ...DEFAULTS, ...(JSON.parse((row?.get('value') as string) || '{}') as Partial<ShareSettings>) }
  } catch {
    return DEFAULTS
  }
}

const linkJson = (l: ShareLink) => ({
  id: l.get('id') as string,
  workId: l.get('workId') as string | null,
  shelfId: l.get('shelfId') as string | null,
  profile: profileOf(l.get('profile')),
  downloads: !!l.get('downloads'),
  expiresAt: l.get('expiresAt') as Date | null,
  lastUsedAt: l.get('lastUsedAt') as Date | null,
  createdAt: l.get('createdAt') as Date
})

/** Links past their day are cleared away whenever links are listed or made. */
const tidy = () => ShareLink.destroy({ where: { expiresAt: { [Op.lt]: new Date() } } })

/** Signed-in routes: make, list and stop links, and the admin's settings. */
export function shareLinksRouter(): Router {
  const r = express.Router()
  const json = express.json({ limit: '10kb' })
  const me = (req: Request) => req.user!.get('id') as string

  r.get(
    '/share-links',
    requireUser,
    wrap(async (req, res) => {
      const settings = await shareSettings()
      const may = settings.enabled && ['admin', 'user'].includes(req.user!.get('role') as string) && !req.user!.get('kidsMode')
      await tidy()
      const target = typeof req.query.workId === 'string' ? { workId: req.query.workId } : typeof req.query.shelfId === 'string' ? { shelfId: req.query.shelfId } : req.query.profile ? { profile: { [Op.ne]: null } } : {}
      if (Object.values(target).some((id) => typeof id === 'string' && !UUID.test(id))) throw missing()
      const links = may ? await ShareLink.findAll({ where: { userId: me(req), ...target }, order: [['createdAt', 'DESC']] }) : []
      if (req.query.profile && isChild(req.user!)) return void res.json({ allowed: false, downloads: false, links: [] })
      res.json({ allowed: may, downloads: may && settings.downloads && (await requestAccess(req)).canDownload, links: links.map(linkJson) })
    })
  )

  r.post(
    '/share-links',
    requireUser,
    memberOnly,
    json,
    wrap(async (req, res) => {
      const settings = await shareSettings()
      if (!settings.enabled) throw Object.assign(new Error('Share links are turned off on this server'), { name: 'Forbidden' })
      const access = await requestAccess(req)
      const { workId, shelfId, downloads, days, profile } = (req.body ?? {}) as Record<string, unknown>
      if ([workId, shelfId, profile].filter(Boolean).length !== 1) throw bad('Share one book or one shelf')
      const shown = profile ? readProfile(profile) : null
      if (shown && isChild(req.user!)) throw Object.assign(new Error("A child's reading can't be shared with a link"), { name: 'Forbidden' })
      if (workId && !(UUID.test(String(workId)) && (await canSeeWork(access, String(workId))))) throw missing()
      if (shelfId && !(UUID.test(String(shelfId)) && (await ReadingShelf.count({ where: { id: String(shelfId), userId: me(req) } })))) throw missing()
      if (days != null && !(Number.isInteger(days) && (days as number) >= 1 && (days as number) <= MOST_DAYS)) throw bad(`A link can last from 1 to ${MOST_DAYS} days`)
      if (downloads && !workId) throw bad('Only a link to one book can offer its files')
      if (downloads && !settings.downloads) throw Object.assign(new Error('Share links on this server cannot offer files'), { name: 'Forbidden' })
      if (downloads && !access.canDownload) throw Object.assign(new Error('Downloads are turned off for this account'), { name: 'Forbidden' })
      await tidy()
      const token = randomBytes(24).toString('base64url')
      const link = await ShareLink.create({
        tokenHash: sha256(token),
        userId: me(req),
        workId: workId ? String(workId) : null,
        shelfId: shelfId ? String(shelfId) : null,
        profile: shown && JSON.stringify(shown),
        downloads: !!downloads,
        expiresAt: days ? new Date(Date.now() + (days as number) * 86_400_000) : null
      })
      await record('Made a share link', { userId: me(req), username: req.user!.get('username') as string, workId: link.get('workId') as string | null })
      // After the "#", so the key stays out of proxies' logs until the page itself asks for it.
      res.status(201).json({ ...linkJson(link), url: `${publicUrl(req)}/#/shared/${token}` })
    })
  )

  r.delete(
    '/share-links/:id',
    requireUser,
    wrap(async (req, res) => {
      const id = String(req.params.id)
      const admin = req.user!.get('role') === 'admin' && !req.user!.get('kidsMode')
      if (UUID.test(id)) await ShareLink.destroy({ where: { id, ...(admin ? {} : { userId: me(req) }) } })
      res.status(204).end()
    })
  )

  /** The settings, and every link there is, so an admin knows what is open. */
  const overview = async () => {
    await tidy()
    const links = await ShareLink.findAll({ order: [['createdAt', 'DESC']], limit: 500 })
    const named = async (model: typeof Work | typeof User | typeof ReadingShelf, key: string, name: string) => {
      const ids = [...new Set(links.map((l) => l.get(key) as string | null).filter((x): x is string => !!x))]
      const rows = ids.length ? await model.findAll({ attributes: ['id', name], where: { id: { [Op.in]: ids } } }) : []
      return new Map(rows.map((x) => [x.get('id') as string, x.get(name) as string]))
    }
    const [works, shelves, users] = await Promise.all([named(Work, 'workId', 'title'), named(ReadingShelf, 'shelfId', 'name'), named(User, 'userId', 'username')])
    return {
      ...(await shareSettings()),
      links: links.map((l) => ({ ...linkJson(l), username: users.get(l.get('userId') as string) ?? '', title: works.get(l.get('workId') as string) ?? shelves.get(l.get('shelfId') as string) ?? profileOf(l.get('profile'))?.name ?? null }))
    }
  }
  r.get(
    '/admin/share-links',
    requireUser,
    adminOnly,
    wrap(async (_req, res) => res.json(await overview()))
  )
  r.put(
    '/admin/share-links',
    requireUser,
    adminOnly,
    json,
    wrap(async (req, res) => {
      const next = await shareSettings()
      for (const key of ['enabled', 'downloads'] as const) {
        if (req.body?.[key] === undefined) continue
        if (typeof req.body[key] !== 'boolean') throw bad(`${key} must be true or false`)
        next[key] = req.body[key]
      }
      await Setting.upsert({ key: SETTING, value: JSON.stringify(next) })
      res.json(await overview())
    })
  )
  return r
}

interface Open {
  link: ShareLink
  access: Access
  shelf: ReadingShelf | null
  profile: Profile | null
  downloads: boolean
}

/** What a link opens now, or null when it opens nothing (any more). */
async function open(token: string): Promise<Open | null> {
  const settings = await shareSettings()
  if (!settings.enabled) return null
  const link = await ShareLink.findOne({ where: { tokenHash: sha256(token) } })
  const until = link?.get('expiresAt') as Date | null | undefined
  if (!link || (until && new Date(until).getTime() <= Date.now())) return null
  const owner = await User.findByPk(link.get('userId') as string)
  if (!owner || owner.get('disabled') || !['admin', 'user'].includes(owner.get('role') as string)) return null
  const access = await accessFor(owner)
  const workId = link.get('workId') as string | null
  if (workId) {
    if (!(await canSeeWork(access, workId))) return null
    return { link, access, shelf: null, profile: null, downloads: !!link.get('downloads') && settings.downloads && access.canDownload }
  }
  const profile = profileOf(link.get('profile'))
  if (profile) return isChild(owner) ? null : { link, access, shelf: null, profile, downloads: false }
  const shelf = await ReadingShelf.findOne({ where: { id: link.get('shelfId') as string, userId: access.userId } })
  return shelf ? { link, access, shelf, profile: null, downloads: false } : null
}

/** Whether a link shows this book. */
async function shows(o: Open, workId: string): Promise<boolean> {
  if (o.profile) return profileShows(o.profile, o.access, workId)
  if (!o.shelf) return o.link.get('workId') === workId
  const { where } = shelfQuery(o.shelf, o.access.userId, o.access)
  return (await Work.count({ where: { [Op.and]: [{ id: workId }, where] } })) > 0
}

/** What a visitor sees of someone's reading. */
async function profileJson(profile: Profile, books: ProfileBooks) {
  const ids = [...new Set([...books.reading, ...books.finished, ...books.favourites])]
  const [works, authors] = await Promise.all([ids.length ? Work.findAll({ attributes: ['id', 'title'], where: { id: { [Op.in]: ids } } }) : [], authorsOf(ids)])
  const titles = new Map(works.map((w) => [w.get('id') as string, w.get('title') as string]))
  const list = (from: string[]) => from.filter((id) => titles.has(id)).map((id) => ({ id, title: titles.get(id), authors: authors.get(id) ?? [], rating: books.ratings.get(id) ?? null }))
  return {
    kind: 'profile',
    name: profile.name,
    ...(profile.parts.includes('finished') ? { finishedCount: books.finishedCount, thisYear: books.thisYear } : {}),
    reading: list(books.reading),
    favourites: list(books.favourites),
    finished: list(books.finished)
  }
}

async function authorsOf(ids: string[]): Promise<Map<string, string[]>> {
  const rows = ids.length
    ? await WorkContributor.findAll({ where: { workId: { [Op.in]: ids }, role: { [Op.in]: ['author', 'writer'] } }, include: [{ model: Contributor, as: 'contributor' }], order: [['position', 'ASC']] })
    : []
  const out = new Map<string, string[]>()
  for (const r of rows) {
    const id = r.get('workId') as string
    out.set(id, [...(out.get(id) ?? []), (r.get('contributor') as Contributor).get('name') as string])
  }
  return out
}

/** The files of a book its sharer may hand out: copies on this server they can see. */
async function sharedFiles(o: Open) {
  const holdings = await Holding.findAll({ where: { kind: 'local' }, include: [{ model: Edition, as: 'edition', required: true, where: { workId: o.link.get('workId') as string } }] })
  const out: { file: File; format: string }[] = []
  for (const h of holdings) {
    if (!(await canSeeHolding(o.access, h.get('id') as string))) continue
    const files = await File.findAll({ where: { holdingId: h.get('id') as string }, order: [['trackIndex', 'ASC'], ['path', 'ASC']] })
    out.push(...files.map((file) => ({ file, format: (h.get('edition') as Edition).get('format') as string })))
  }
  return out
}

const plain = (html: string | null | undefined) =>
  (html ?? '')
    .replace(/<\/(p|div|li|h\d)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

/** What a link shows. No sign-in: the key in the address is what lets someone in. */
export function publicShareRouter(): Router {
  const r = express.Router()

  const opened = (fn: (o: Open, req: Request, res: Response) => Promise<unknown>) =>
    wrap(async (req, res) => {
      res.set({ 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'private, no-store' })
      const o = await open(String(req.params.token))
      if (!o) return void res.status(404).json({ error: 'This link has stopped working' })
      await fn(o, req, res)
    })

  r.get(
    '/shared/:token',
    opened(async (o, req, res) => {
      await o.link.update({ lastUsedAt: new Date() })
      if (o.profile) return void res.json(await profileJson(o.profile, await profileBooks(o.profile, o.access)))
      if (o.shelf) {
        const { where, order } = shelfQuery(o.shelf, o.access.userId, o.access)
        const offset = Math.min(1_000_000, Math.max(0, Math.trunc(Number(req.query.offset)) || 0))
        const [total, works] = await Promise.all([Work.count({ where: where as never }), Work.findAll({ attributes: ['id', 'title'], where: where as never, order, limit: PAGE, offset })])
        const authors = await authorsOf(works.map((w) => w.get('id') as string))
        return void res.json({ kind: 'shelf', name: o.shelf.get('name'), total, books: works.map((w) => ({ id: w.get('id'), title: w.get('title'), authors: authors.get(w.get('id') as string) ?? [] })) })
      }
      const id = o.link.get('workId') as string
      const [work, authors, files] = await Promise.all([Work.findByPk(id, { rejectOnEmpty: true }), authorsOf([id]), o.downloads ? sharedFiles(o) : []])
      res.json({
        kind: 'book',
        id,
        title: work.get('title'),
        authors: authors.get(id) ?? [],
        description: plain(work.get('description') as string | null),
        files: files.map(({ file, format }) => ({ id: file.get('id'), name: path.basename(file.get('path') as string), format, size: Number(file.get('size')) || null }))
      })
    })
  )

  r.get(
    '/shared/:token/covers/:workId',
    opened(async (o, req, res) => {
      const id = String(req.params.workId)
      const found = UUID.test(id) && (await shows(o, id)) ? await workCover(id) : null
      if (!found) return void res.status(404).json({ error: 'No cover' })
      const cover = await sizedCover(found, Number(req.query.w) || 480)
      res.type(cover.type).sendFile(cover.path, { dotfiles: 'allow', headers: { 'Cache-Control': 'private, max-age=3600' } })
    })
  )

  r.get(
    '/shared/:token/files/:fileId',
    opened(async (o, req, res) => {
      const found = o.downloads ? (await sharedFiles(o)).find(({ file }) => file.get('id') === String(req.params.fileId)) : null
      const p = found?.file.get('path') as string | undefined
      if (!p || !existsSync(p)) return void res.status(404).json({ error: 'Not found' })
      // Always saved, never opened in place: a web page inside a book must not run as this server's own.
      await sendFile(res, p, 'application/octet-stream')
    })
  )
  return r
}
