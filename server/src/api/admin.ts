import { readdirSync } from 'node:fs'
import path from 'node:path'
import express, { type Router } from 'express'
import { Op } from 'sequelize'
import { hashPassword, requireUser } from '../auth/index.js'
import { INBOX_SETTING } from '../housekeeping/inbox.js'
import type { JobQueue } from '../jobs/queue.js'
import { LIBRARY_RULES } from '../library/library-types.js'
import { LIBRARY_SCAN_JOB } from '../library/scan.js'
import { Edition, Holding, Library, LIBRARY_TYPES, Podcast, Setting, StoreAccount, User, Work, type LibraryType } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { unlink } from '../stores/accounts.js'
import { adminOnly, wrap } from './util.js'

const ROLES = ['admin', 'user', 'requester', 'guest'] as const
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const libraryJson = (l: Library) => ({
  id: l.get('id'),
  name: l.get('name'),
  type: l.get('type'),
  folders: l.get('folders') ?? [],
  template: (l.get('settings') as { template?: string } | null)?.template ?? null,
  // Write matched and edited details into the book files themselves (EPUB, CBZ, audio tags).
  writeMetadata: !!(l.get('settings') as { writeMetadata?: boolean } | null)?.writeMetadata
})

const userJson = (u: User) => ({ id: u.get('id'), username: u.get('username'), role: u.get('role'), createdAt: u.get('createdAt') })

function cleanFolders(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error('folders must be a list of folder paths')
  const folders = [...new Set(value.map((f) => String(f).trim()).filter(Boolean))]
  for (const f of folders) if (!path.isAbsolute(f)) throw new Error(`Give the full path of each folder (${f} is not)`)
  return folders
}

/** Libraries, accounts and server settings. Every route is for admins. */
export function adminRouter(services: { queue?: JobQueue; plugins?: PluginHost }): Router {
  const r = express.Router()
  r.use(express.json({ limit: '256kb' }))
  const guard = [requireUser, adminOnly]
  const queue = () => {
    if (!services.queue) throw new Error('The job queue is not running')
    return services.queue
  }

  // Libraries
  r.get(
    '/admin/libraries',
    ...guard,
    wrap(async (_req, res) => {
      const libs = await Library.findAll({ order: [['name', 'ASC']] })
      res.json({ libraries: libs.map(libraryJson), types: LIBRARY_TYPES.map((t) => ({ type: t, description: LIBRARY_RULES[t].description })) })
    })
  )
  r.post(
    '/admin/libraries',
    ...guard,
    wrap(async (req, res) => {
      const { name, type, folders, template, scan } = (req.body ?? {}) as { name?: string; type?: string; folders?: unknown; template?: string; scan?: boolean }
      if (!name?.trim()) throw new Error('Give the library a name')
      if (!LIBRARY_TYPES.includes(type as LibraryType)) throw new Error(`Choose a type: ${LIBRARY_TYPES.join(', ')}`)
      const list = type === 'physical' ? [] : cleanFolders(folders ?? [])
      const lib = await Library.create({ name: name.trim(), type, folders: list, settings: template ? { template } : {} })
      const jobId = scan !== false && list.length && services.queue ? ((await services.queue.enqueue(LIBRARY_SCAN_JOB, { libraryId: lib.get('id') })).get('id') as string) : null
      res.status(201).json({ ...libraryJson(lib), scanJobId: jobId })
    })
  )
  r.patch(
    '/admin/libraries/:id',
    ...guard,
    wrap(async (req, res) => {
      const lib = UUID.test(String(req.params.id)) ? await Library.findByPk(String(req.params.id)) : null
      if (!lib) return void res.status(404).json({ error: 'Library not found' })
      const { name, folders, template, writeMetadata } = (req.body ?? {}) as { name?: string; folders?: unknown; template?: string | null; writeMetadata?: boolean }
      if (name !== undefined) {
        if (!name.trim()) throw new Error('Give the library a name')
        lib.set('name', name.trim())
      }
      if (folders !== undefined) lib.set('folders', cleanFolders(folders))
      if (template !== undefined) lib.set('settings', { ...((lib.get('settings') as object) ?? {}), template: template || undefined })
      if (writeMetadata !== undefined) lib.set('settings', { ...((lib.get('settings') as object) ?? {}), writeMetadata: !!writeMetadata })
      await lib.save()
      res.json(libraryJson(lib))
    })
  )
  r.post(
    '/admin/libraries/:id/scan',
    ...guard,
    wrap(async (req, res) => {
      const lib = UUID.test(String(req.params.id)) ? await Library.findByPk(String(req.params.id)) : null
      if (!lib) return void res.status(404).json({ error: 'Library not found' })
      res.status(202).json({ jobId: (await queue().enqueue(LIBRARY_SCAN_JOB, { libraryId: lib.get('id') })).get('id') })
    })
  )
  r.delete(
    '/admin/libraries/:id',
    ...guard,
    wrap(async (req, res) => {
      const lib = UUID.test(String(req.params.id)) ? await Library.findByPk(String(req.params.id)) : null
      if (!lib) return void res.status(404).json({ error: 'Library not found' })
      const libraryId = lib.get('id') as string
      // Files on disk stay where they are. The catalogue forgets this library's copies, and books
      // left with no copy anywhere, unless they are on the wanted list.
      await Library.sequelize!.transaction(async (transaction) => {
        const holdings = await Holding.findAll({ attributes: ['id', 'editionId'], where: { libraryId }, transaction })
        const editionIds = [...new Set(holdings.map((h) => h.get('editionId') as string))]
        for (let i = 0; i < holdings.length; i += 500) await Holding.destroy({ where: { id: { [Op.in]: holdings.slice(i, i + 500).map((h) => h.get('id') as string) } }, transaction })
        for (let i = 0; i < editionIds.length; i += 500) {
          const editions = await Edition.findAll({ where: { id: { [Op.in]: editionIds.slice(i, i + 500) } }, include: [{ model: Holding, as: 'holdings', attributes: ['id'] }], transaction })
          for (const e of editions) {
            if (((e.get('holdings') as Holding[]) ?? []).length) continue
            const workId = e.get('workId') as string
            await e.destroy({ transaction })
            const work = await Work.findByPk(workId, { include: [{ model: Edition, as: 'editions', attributes: ['id'] }], transaction })
            if (work && !((work.get('editions') as Edition[]) ?? []).length && !work.get('status')) await work.destroy({ transaction })
          }
        }
        // Shows keep their downloads; later ones go to another podcasts library.
        await Podcast.update({ libraryId: null, folder: null }, { where: { libraryId }, transaction })
        await lib.destroy({ transaction })
      })
      res.status(204).end()
    })
  )

  // Folder picker: lists the folders the server can see, for choosing library and inbox folders.
  r.get(
    '/admin/folders',
    ...guard,
    wrap(async (req, res) => {
      const at = typeof req.query.path === 'string' && req.query.path ? path.resolve(req.query.path) : path.parse(process.cwd()).root
      let folders: string[]
      try {
        folders = readdirSync(at, { withFileTypes: true })
          .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
          .map((d) => d.name)
          .sort((a, b) => a.localeCompare(b))
      } catch {
        throw new Error(`Can't open ${at}`)
      }
      res.json({ path: at, parent: path.dirname(at) === at ? null : path.dirname(at), folders: folders.map((name) => ({ name, path: path.join(at, name) })) })
    })
  )

  // Accounts
  r.get(
    '/admin/users',
    ...guard,
    wrap(async (_req, res) => {
      res.json({ users: (await User.findAll({ order: [['username', 'ASC']] })).map(userJson), roles: ROLES })
    })
  )
  r.post(
    '/admin/users',
    ...guard,
    wrap(async (req, res) => {
      const { username, password, role = 'user' } = (req.body ?? {}) as { username?: string; password?: string; role?: string }
      if (!username?.trim()) throw new Error('Give a username')
      if (!password || password.length < 8) throw new Error('The password needs at least 8 characters')
      if (!ROLES.includes(role as (typeof ROLES)[number])) throw new Error(`Choose a role: ${ROLES.join(', ')}`)
      if (await User.findOne({ where: { username: username.trim() } })) throw new Error('That username is taken')
      const user = await User.create({ username: username.trim(), role, passwordHash: await hashPassword(password) })
      res.status(201).json(userJson(user))
    })
  )
  r.patch(
    '/admin/users/:id',
    ...guard,
    wrap(async (req, res) => {
      const user = UUID.test(String(req.params.id)) ? await User.findByPk(String(req.params.id)) : null
      if (!user) return void res.status(404).json({ error: 'Account not found' })
      const { password, role } = (req.body ?? {}) as { password?: string; role?: string }
      if (role !== undefined) {
        if (!ROLES.includes(role as (typeof ROLES)[number])) throw new Error(`Choose a role: ${ROLES.join(', ')}`)
        if (user.get('role') === 'admin' && role !== 'admin' && (await User.count({ where: { role: 'admin' } })) === 1) throw new Error('Keep at least one admin')
        user.set('role', role)
      }
      if (password !== undefined) {
        if (password.length < 8) throw new Error('The password needs at least 8 characters')
        user.set('passwordHash', await hashPassword(password))
      }
      await user.save()
      res.json(userJson(user))
    })
  )
  r.delete(
    '/admin/users/:id',
    ...guard,
    wrap(async (req, res) => {
      const user = UUID.test(String(req.params.id)) ? await User.findByPk(String(req.params.id)) : null
      if (!user) return void res.status(404).json({ error: 'Account not found' })
      if (user.get('id') === req.user!.get('id')) throw new Error("You can't remove your own account")
      if (user.get('role') === 'admin' && (await User.count({ where: { role: 'admin' } })) === 1) throw new Error('Keep at least one admin')
      // Store accounts aren't tied to the account in the database, so unlink them first: otherwise
      // their saved sign-ins would stay behind and keep syncing for nobody.
      for (const account of await StoreAccount.findAll({ where: { userId: user.get('id') } })) await unlink(services.plugins, account)
      await user.destroy()
      res.status(204).end()
    })
  )

  // Settings
  r.get(
    '/admin/settings',
    ...guard,
    wrap(async (_req, res) => {
      const inbox = await Setting.findByPk(INBOX_SETTING)
      res.json({ inboxFolder: (inbox?.get('value') as string) || process.env.INBOX_DIR || null })
    })
  )
  r.put(
    '/admin/settings',
    ...guard,
    wrap(async (req, res) => {
      const { inboxFolder } = (req.body ?? {}) as { inboxFolder?: string | null }
      if (inboxFolder !== undefined) {
        const value = inboxFolder?.trim() || ''
        if (value && !path.isAbsolute(value)) throw new Error('Give the full path of the inbox folder')
        await Setting.upsert({ key: INBOX_SETTING, value })
      }
      const inbox = await Setting.findByPk(INBOX_SETTING)
      res.json({ inboxFolder: (inbox?.get('value') as string) || process.env.INBOX_DIR || null })
    })
  )

  return r
}
