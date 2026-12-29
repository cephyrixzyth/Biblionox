import { aboutInLanguage } from '../i18n/about.js'
import { readdirSync } from 'node:fs'
import { forgetPerson } from '../social/together.js'
import path from 'node:path'
import express, { type Request, type Router } from 'express'
import { Op } from 'sequelize'
import { hashPassword, requireUser, signOutEverywhere } from '../auth/index.js'
import { publicAuthConfig, saveAuthConfig } from '../auth/config.js'
import { tryDirectory } from '../auth/ldap.js'
import { resetOidcCache } from '../auth/oidc.js'
import { setWorkTags, workTags } from '../library/tags.js'
import { runDoctor } from '../housekeeping/doctor.js'
import { INBOX_SETTING } from '../housekeeping/inbox.js'
import type { JobQueue } from '../jobs/queue.js'
import { LIBRARY_RULES } from '../library/library-types.js'
import { lastScans, LIBRARY_SCAN_JOB } from '../library/scan.js'
import { AccountLink, ApiKey, OAuthGrant, Passkey, Edition, Holding, Job, Library, LIBRARY_TYPES, Podcast, Setting, StoreAccount, User, UserIdentity, UserLibraryGrant, Work, WorkTag, type LibraryType } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { unlink } from '../stores/accounts.js'
import { cleanEmail, endResetLinks, makeInvite, resetLinkFor } from '../auth/links.js'
import { applyAccess } from './user-access.js'
import { adminOnly, publicUrl, wrap } from './util.js'
import { UUID } from '../ids.js'
import { outsideSettings, saveOutsideSettings } from '../outside/settings.js'

const ROLES = ['admin', 'user', 'requester', 'guest'] as const

const libraryJson = (l: Library) => ({
  id: l.get('id'),
  name: l.get('name'),
  type: l.get('type'),
  folders: l.get('folders') ?? [],
  template: (l.get('settings') as { template?: string } | null)?.template ?? null,
  // Write matched and edited details into the book files themselves (EPUB, CBZ, audio tags).
  writeMetadata: !!(l.get('settings') as { writeMetadata?: boolean } | null)?.writeMetadata,
  // A scanned ebook, audiobook or copy of a book already here joins it rather than making another.
  joinBooks: (l.get('settings') as { joinBooks?: boolean } | null)?.joinBooks !== false,
  // Scans take titles, authors and series from inside EPUB and CBZ files where they say.
  readDetails: (l.get('settings') as { readDetails?: boolean } | null)?.readDetails !== false,
  // Whether a comics or manga library's scan makes a CBZ beside each folder of pictures.
  packPictures: !!(l.get('settings') as { packPictures?: boolean } | null)?.packPictures
})

async function userJson(u: User) {
  const id = u.get('id') as string
  const [grants, identities] = await Promise.all([UserLibraryGrant.findAll({ where: { userId: id }, attributes: ['libraryId'] }), UserIdentity.count({ where: { userId: id } })])
  return {
    id,
    username: u.get('username'),
    role: u.get('role'),
    createdAt: u.get('createdAt'),
    disabled: !!u.get('disabled'),
    hasPassword: !!u.get('passwordHash'),
    email: u.get('email') ?? null,
    twoFactor: !!u.get('totpEnabledAt'),
    linkedSignOn: identities > 0,
    access: {
      allLibraries: u.get('allLibraries') !== false,
      libraryIds: grants.map((g) => g.get('libraryId') as string),
      canDownload: u.get('canDownload') !== false,
      maxAgeRating: u.get('maxAgeRating') ?? null,
      includeUnrated: u.get('includeUnrated') !== false,
      hiddenTags: (u.get('hiddenTags') as string[]) ?? [],
      kidsMode: !!u.get('kidsMode'),
      kidsPin: !!u.get('kidsPinHash')
    }
  }
}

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
    wrap(async (req, res) => {
      const [libs, scans] = await Promise.all([Library.findAll({ order: [['name', 'ASC']] }), lastScans()])
      res.json({ libraries: libs.map((l) => ({ ...libraryJson(l), lastScan: scans.get(l.get('id') as string) ?? null })), types: aboutInLanguage(req, LIBRARY_TYPES.map((t) => ({ type: t, description: LIBRARY_RULES[t].description }))) })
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
      const { name, folders, template, writeMetadata, joinBooks, readDetails, packPictures } = (req.body ?? {}) as { name?: string; folders?: unknown; template?: string | null; writeMetadata?: boolean; joinBooks?: boolean; readDetails?: boolean; packPictures?: boolean }
      if (name !== undefined) {
        if (!name.trim()) throw new Error('Give the library a name')
        lib.set('name', name.trim())
      }
      if (folders !== undefined) lib.set('folders', cleanFolders(folders))
      if (template !== undefined) lib.set('settings', { ...((lib.get('settings') as object) ?? {}), template: template || undefined })
      if (writeMetadata !== undefined) lib.set('settings', { ...((lib.get('settings') as object) ?? {}), writeMetadata: !!writeMetadata })
      if (joinBooks !== undefined) lib.set('settings', { ...((lib.get('settings') as object) ?? {}), joinBooks: !!joinBooks })
      if (readDetails !== undefined) lib.set('settings', { ...((lib.get('settings') as object) ?? {}), readDetails: !!readDetails })
      if (packPictures !== undefined) lib.set('settings', { ...((lib.get('settings') as object) ?? {}), packPictures: !!packPictures })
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
      // A second press, or the hourly scan already at it, gets the scan that is waiting or running.
      // Two scans of one folder side by side both tried to add each new book, and one failed on every book.
      const busy = (await Job.findAll({ attributes: ['id', 'payload'], where: { type: LIBRARY_SCAN_JOB, status: { [Op.in]: ['queued', 'running'] } } })).find(
        (j) => (j.get('payload') as { libraryId?: string }).libraryId === lib.get('id')
      )
      if (busy) return void res.status(202).json({ jobId: busy.get('id'), already: true })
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

  // Doctor: checks the server's surroundings (database, folders, tools, connections, jobs).
  r.get(
    '/admin/doctor',
    ...guard,
    wrap(async (req, res) => {
      res.json({ checks: await runDoctor(Library.sequelize!, services.plugins, typeof req.query.lang === 'string' ? req.query.lang : undefined), at: new Date().toISOString() })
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
      res.json({ users: await Promise.all((await User.findAll({ order: [['username', 'ASC']] })).map(userJson)), roles: ROLES })
    })
  )
  r.post(
    '/admin/users',
    ...guard,
    wrap(async (req, res) => {
      const { username, password, role = 'user', access } = (req.body ?? {}) as { username?: string; password?: string; role?: string; access?: unknown }
      if (!username?.trim()) throw new Error('Give a username')
      if (!password || password.length < 8) throw new Error('The password needs at least 8 characters')
      if (!ROLES.includes(role as (typeof ROLES)[number])) throw new Error(`Choose a role: ${ROLES.join(', ')}`)
      if (await User.findOne({ where: { username: username.trim() } })) throw new Error('That username is taken')
      const passwordHash = await hashPassword(password)
      // All or nothing: limits that can't be saved must not leave an account without them.
      const user = await User.sequelize!.transaction(async (transaction) => {
        const u = await User.create({ username: username.trim(), role, passwordHash }, { transaction })
        await applyAccess(u, access, transaction)
        await u.save({ transaction })
        return u
      })
      res.status(201).json(await userJson(user))
    })
  )
  r.patch(
    '/admin/users/:id',
    ...guard,
    wrap(async (req, res) => {
      const user = UUID.test(String(req.params.id)) ? await User.findByPk(String(req.params.id)) : null
      if (!user) return void res.status(404).json({ error: 'Account not found' })
      const { password, role, access, disabled, resetTwoFactor, signOut, email } = (req.body ?? {}) as {
        password?: string
        role?: string
        access?: unknown
        disabled?: boolean
        resetTwoFactor?: boolean
        signOut?: boolean
        email?: string | null
      }
      const self = user.get('id') === req.user!.get('id')
      if (role !== undefined) {
        if (!ROLES.includes(role as (typeof ROLES)[number])) throw new Error(`Choose a role: ${ROLES.join(', ')}`)
        if (user.get('role') === 'admin' && role !== 'admin' && (await User.count({ where: { role: 'admin' } })) === 1) throw new Error('Keep at least one admin')
        user.set('role', role)
      }
      if (password !== undefined) {
        if (password.length < 8) throw new Error('The password needs at least 8 characters')
        user.set('passwordHash', await hashPassword(password))
      }
      if (disabled !== undefined) {
        if (self && disabled) throw new Error("You can't turn off your own account")
        if (disabled && user.get('role') === 'admin' && (await User.count({ where: { role: 'admin', disabled: false } })) === 1) throw new Error('Keep at least one admin')
        user.set('disabled', !!disabled)
      }
      // For someone who lost their phone: they sign in with their password alone and set it up again.
      if (resetTwoFactor === true) user.set({ totpSecret: null, totpEnabledAt: null, totpLastStep: null, recoveryCodes: [] })
      if (email !== undefined) user.set('email', cleanEmail(email))
      await applyAccess(user, access)
      await user.save()
      if (email !== undefined || password !== undefined || disabled === true) await endResetLinks(user.get('id') as string)
      // A new password, a turned-off account or a reset ends every session and API key.
      if (signOut === true || password !== undefined || disabled === true || resetTwoFactor === true) {
        await signOutEverywhere(user.get('id') as string, self ? (req.authSession?.get('id') as string | undefined) : undefined)
        if (!self || disabled) await ApiKey.update({ revokedAt: new Date() }, { where: { userId: user.get('id'), revokedAt: null } })
        if (!self || disabled) await OAuthGrant.update({ revokedAt: new Date(), refreshHash: null }, { where: { userId: user.get('id'), revokedAt: null } })
        if (!self) await user.update({ tokensValidAfter: new Date() })
        // A passkey stands in for the password, so it goes when the password does. Signing someone out leaves it.
        if (!self && (password !== undefined || disabled === true || resetTwoFactor === true)) await Passkey.destroy({ where: { userId: user.get('id') } })
      }
      res.json(await userJson(user))
    })
  )
  // A link to choose a new password, for the admin to pass on. Shown once; only its hash is kept.
  r.post(
    '/admin/users/:id/reset-link',
    ...guard,
    wrap(async (req, res) => {
      const user = UUID.test(String(req.params.id)) ? await User.findByPk(String(req.params.id)) : null
      if (!user) return void res.status(404).json({ error: 'Account not found' })
      res.locals.activity = user.get('username')
      res.status(201).json(await resetLinkFor(user, req.user!.get('id') as string, publicUrl(req)))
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
      await forgetPerson(user.get('id') as string)
      await OAuthGrant.destroy({ where: { userId: user.get('id') } })
      await user.destroy()
      res.status(204).end()
    })
  )

  // Invitations
  const inviteJson = (l: AccountLink, names: Map<string, string>) => ({
    id: l.get('id'),
    role: l.get('role'),
    note: l.get('note') ?? null,
    access: l.get('access'),
    createdBy: names.get(l.get('createdBy') as string) ?? null,
    createdAt: l.get('createdAt'),
    expiresAt: l.get('expiresAt'),
    usedAt: l.get('usedAt') ?? null,
    usedBy: l.get('usedBy') ?? null
  })
  r.get(
    '/admin/invites',
    ...guard,
    wrap(async (_req, res) => {
      const links = await AccountLink.findAll({ where: { kind: 'invite' }, order: [['createdAt', 'DESC']], limit: 100 })
      const names = new Map((await User.findAll({ where: { role: 'admin' }, attributes: ['id', 'username'] })).map((u) => [u.get('id') as string, u.get('username') as string]))
      res.json({ invites: links.map((l) => inviteJson(l, names)) })
    })
  )
  r.post(
    '/admin/invites',
    ...guard,
    wrap(async (req, res) => {
      const { role = 'user', access, note, days = 7 } = (req.body ?? {}) as { role?: string; access?: { allLibraries?: unknown; libraryIds?: unknown }; note?: unknown; days?: unknown }
      if (!ROLES.includes(role as (typeof ROLES)[number])) throw new Error(`Choose a role: ${ROLES.join(', ')}`)
      const lasts = Number(days)
      if (!Number.isInteger(lasts) || lasts < 1 || lasts > 90) throw new Error('An invitation can last from 1 to 90 days')
      const allLibraries = access?.allLibraries !== false
      const asked = Array.isArray(access?.libraryIds) ? [...new Set(access.libraryIds.map(String))].filter((x) => UUID.test(x)) : []
      const libraryIds = asked.length ? (await Library.findAll({ where: { id: { [Op.in]: asked } }, attributes: ['id'] })).map((l) => l.get('id') as string) : []
      if (!allLibraries && role !== 'admin' && !libraryIds.length) throw new Error('Pick at least one library')
      const made = await makeInvite(
        { role, access: { allLibraries, libraryIds: allLibraries ? [] : libraryIds }, note: typeof note === 'string' && note.trim() ? note.trim().slice(0, 200) : null, days: lasts },
        req.user!.get('id') as string,
        publicUrl(req)
      )
      res.locals.activity = [role, made.link.get('note')].filter(Boolean).join(': ')
      res.status(201).json({ url: made.url, invite: inviteJson(made.link, new Map([[req.user!.get('id') as string, req.user!.get('username') as string]])) })
    })
  )
  r.delete(
    '/admin/invites/:id',
    ...guard,
    wrap(async (req, res) => {
      const id = String(req.params.id)
      const n = UUID.test(id) ? await AccountLink.destroy({ where: { id, kind: 'invite' } }) : 0
      if (!n) return void res.status(404).json({ error: 'Invitation not found' })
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

  // Sign-in settings: password sign-in, single sign-on, reverse proxy, session length, kids mode age.
  r.get(
    '/admin/auth',
    ...guard,
    wrap(async (req, res) => {
      res.json({ ...(await publicAuthConfig()), callbackUrl: `${publicUrl(req)}/api/v2/auth/oidc/callback` })
    })
  )
  r.put(
    '/admin/auth',
    ...guard,
    wrap(async (req, res) => {
      await saveAuthConfig(req.body)
      resetOidcCache()
      res.json({ ...(await publicAuthConfig()), callbackUrl: `${publicUrl(req)}/api/v2/auth/oidc/callback` })
    })
  )

  // Whether the saved directory settings work, and what the directory says about one person.
  r.post(
    '/admin/auth/directory/test',
    ...guard,
    wrap(async (req, res) => {
      const username = String(req.body?.username ?? '').trim().slice(0, 200)
      const { person } = await tryDirectory(username || undefined)
      res.json({ ok: true, person: person && { dn: person.dn, username: person.username, email: person.email ?? null, groups: person.groups, role: person.role } })
    })
  )

  // Which ways in for other apps are on, and the address of each.
  const outsideJson = async (req: Request) => ({
    ...(await outsideSettings()),
    addresses: { comics: `${publicUrl(req)}/komga`, managers: `${publicUrl(req)}/arr`, assistants: `${publicUrl(req)}/mcp`, podcasts: publicUrl(req) } // leak-scan:allow
  })
  r.get('/admin/outside', ...guard, wrap(async (req, res) => res.json(await outsideJson(req))))
  r.put(
    '/admin/outside',
    ...guard,
    wrap(async (req, res) => {
      await saveOutsideSettings(req.body)
      res.json(await outsideJson(req))
    })
  )

  // Age rating and tags of a book, which the per-person limits match.
  r.get(
    '/admin/works/:id/access',
    ...guard,
    wrap(async (req, res) => {
      const work = UUID.test(String(req.params.id)) ? await Work.findByPk(String(req.params.id), { attributes: ['id', 'ageRating'] }) : null
      if (!work) return void res.status(404).json({ error: 'Book not found' })
      res.json({ ageRating: work.get('ageRating') ?? null, tags: await workTags(work.get('id') as string) })
    })
  )
  r.put(
    '/admin/works/:id/access',
    ...guard,
    wrap(async (req, res) => {
      const work = UUID.test(String(req.params.id)) ? await Work.findByPk(String(req.params.id)) : null
      if (!work) return void res.status(404).json({ error: 'Book not found' })
      const { ageRating, tags } = (req.body ?? {}) as { ageRating?: number | null; tags?: unknown }
      if (ageRating !== undefined) {
        const v = ageRating === null ? null : Number(ageRating)
        if (v !== null && (!Number.isInteger(v) || v < 0 || v > 21)) throw new Error('The age rating must be a whole number from 0 to 21')
        await work.update({ ageRating: v })
      }
      if (tags !== undefined) await setWorkTags(work.get('id') as string, tags as string[])
      const saved = await workTags(work.get('id') as string)
      res.json({ ageRating: work.get('ageRating') ?? null, tags: saved })
    })
  )

  // Every tag in the library with how many books have it, for choosing tags to hide.
  r.get(
    '/admin/tags',
    ...guard,
    wrap(async (_req, res) => {
      const rows = (await WorkTag.findAll({
        attributes: ['tag', [WorkTag.sequelize!.fn('COUNT', WorkTag.sequelize!.col('id')), 'books']],
        group: ['tag'],
        order: [['tag', 'ASC']],
        raw: true
      })) as unknown as { tag: string; books: number | string }[]
      res.json({ tags: rows.map((t) => ({ tag: t.tag, books: Number(t.books) })) })
    })
  )

  return r
}
