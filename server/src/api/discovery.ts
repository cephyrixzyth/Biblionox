import { aboutInLanguage } from '../i18n/about.js'
import express, { type Router } from 'express'
import type { Sequelize } from 'sequelize'
import { requestAccess } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { DISCOVERY_ADD_JOB, DISCOVERY_REFRESH_JOB } from '../discovery/jobs.js'
import { cleanLayout, HomeRows, mergeLayout, shelfIdsOf, DISCOVERY_ROWS, type HomeRow } from '../discovery/home.js'
import { discoverySettings, isShelf, saveDiscoverySettings, type DiscoveryService } from '../discovery/service.js'
import type { JobQueue } from '../jobs/queue.js'
import type { PluginManifest } from '@biblionox/sdk'
import { maskSettings, MASK } from '../acquisition/secrets.js'
import { Job, PluginRecord, PluginScope, ReadingShelf, UserPreferences } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { loadForList, worksJson } from './library.js'
import { adminOnly, wrap } from './util.js'

export interface DiscoveryRouterOptions {
  sequelize: Sequelize
  queue?: JobQueue
  discovery?: DiscoveryService
  plugins?: PluginHost
}

/** Home page rows, the person's home layout, and the deals and free-books rows. */
export function discoveryRouter(options: DiscoveryRouterOptions): Router {
  const r = express.Router()
  const json = express.json({ limit: '100kb' })
  const admin = [requireUser, adminOnly]

  // Shop rows hold books nobody has rated, so people with an age limit or in kids mode don't get them.
  const shopsAllowed = async (req: express.Request) => {
    const a = await requestAccess(req)
    return !a.kidsMode && a.maxAge === null
  }

  async function layoutFor(userId: string) {
    const row = await UserPreferences.findByPk(userId)
    return mergeLayout(row?.get('home'), await shelfIdsOf(userId))
  }

  r.get(
    '/home',
    requireUser,
    wrap(async (req, res) => {
      const userId = req.user!.get('id') as string
      const access = await requestAccess(req)
      const layout = await layoutFor(userId)
      const hidden = new Set(layout.hidden)
      const rows = new HomeRows(userId, access)
      const wanted = layout.order.filter((id) => !hidden.has(id) && id !== 'libraries' && !(DISCOVERY_ROWS as readonly string[]).includes(id))
      // One row failing (a strange tag, say) doesn't take Home down.
      const built = (await Promise.all(wanted.map((id) => rows.row(id).catch(() => null)))).filter((x): x is HomeRow => !!x)
      const ids = [...new Set(built.flatMap((b) => b.workIds))]
      const works = new Map((await worksJson(await loadForList(ids), userId, access)).map((w) => [w.id as string, w]))
      const settings = await discoverySettings()
      const shops = settings.enabled && (await shopsAllowed(req))
      const sources: Record<string, number> = {}
      if (shops && options.discovery) for (const shelf of DISCOVERY_ROWS) sources[shelf] = (await options.discovery.sources(shelf)).length
      const shelves = await ReadingShelf.findAll({ attributes: ['id', 'name'], where: { userId } })
      res.json({
        layout,
        shelfNames: Object.fromEntries(shelves.map((sh) => [`shelf:${sh.get('id')}`, sh.get('name') as string])),
        rows: built.map((b) => ({ id: b.id, about: b.about ?? null, link: b.link ?? null, works: b.workIds.map((id) => works.get(id)).filter(Boolean) })),
        discovery: { enabled: shops && !!options.discovery, sources }
      })
    })
  )

  r.get(
    '/me/home',
    requireUser,
    wrap(async (req, res) => {
      res.json(await layoutFor(req.user!.get('id') as string))
    })
  )

  r.put(
    '/me/home',
    json,
    requireUser,
    wrap(async (req, res) => {
      if (req.user!.get('role') === 'guest') return void res.status(403).json({ error: 'Guests cannot change settings' })
      const userId = req.user!.get('id') as string
      const layout = cleanLayout(req.body, await shelfIdsOf(userId))
      const row = (await UserPreferences.findByPk(userId)) ?? UserPreferences.build({ userId, reader: {} })
      row.set('home', layout)
      await row.save()
      res.json(layout)
    })
  )

  r.get(
    '/discover/settings',
    ...admin,
    wrap(async (_req, res) => {
      const sources: Record<string, { id: string; name: string }[]> = {}
      if (options.discovery) for (const shelf of DISCOVERY_ROWS) sources[shelf] = await options.discovery.sources(shelf)
      res.json({ ...(await discoverySettings()), sources })
    })
  )

  r.put(
    '/discover/settings',
    json,
    ...admin,
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { country?: string; minDiscount?: number; enabled?: boolean }
      res.json(await saveDiscoverySettings({ country: b.country, minDiscount: b.minDiscount, enabled: typeof b.enabled === 'boolean' ? b.enabled : undefined }))
    })
  )

  // The plugins that fill the shop and free-book rows, with their settings, for the admin page.
  const sourceJson = async (rec: PluginRecord) => {
    const m = rec.get('manifest') as PluginManifest
    const scope = await PluginScope.findOne({ where: { pluginId: rec.get('id'), scope: 'global' } })
    return {
      id: rec.get('id') as string,
      name: m.name,
      description: m.description ?? '',
      homepage: m.homepage ?? null,
      shelves: m.discoveryShelves ?? [],
      enabled: rec.get('enabled') as boolean,
      settingsSchema: m.settings ?? { type: 'object', properties: {} },
      settings: maskSettings(m.settings, (scope?.get('settings') as Record<string, unknown>) ?? {})
    }
  }

  r.get(
    '/discover/sources',
    ...admin,
    wrap(async (req, res) => {
      const recs = (await PluginRecord.findAll({ order: [['id', 'ASC']] })).filter((p) => (p.get('manifest') as PluginManifest).provides.includes('discovery'))
      res.json({ sources: aboutInLanguage(req, await Promise.all(recs.map(sourceJson))) })
    })
  )

  r.put(
    '/discover/sources/:id',
    json,
    ...admin,
    wrap(async (req, res) => {
      if (!options.plugins) return void res.status(503).json({ error: 'Plugins are not available' })
      const rec = await PluginRecord.findByPk(String(req.params.id))
      const m = rec?.get('manifest') as PluginManifest | undefined
      if (!rec || !m?.provides.includes('discovery')) return void res.status(404).json({ error: 'Not found' })
      const b = (req.body ?? {}) as { enabled?: unknown; settings?: unknown }
      if (b.settings !== undefined) {
        if (!b.settings || typeof b.settings !== 'object' || Array.isArray(b.settings)) throw new Error('settings must be an object')
        const scope = await PluginScope.findOne({ where: { pluginId: rec.get('id'), scope: 'global' } })
        const stored = (scope?.get('settings') as Record<string, unknown>) ?? {}
        const next: Record<string, unknown> = {}
        for (const [k, p] of Object.entries(m.settings?.properties ?? {})) {
          const v = (b.settings as Record<string, unknown>)[k]
          // A secret shown masked, or left out, keeps what was saved.
          if (p.secret && (v === MASK || v === undefined)) {
            if (stored[k] !== undefined) next[k] = stored[k]
            continue
          }
          if (v === undefined || v === null || v === '') continue
          if (p.type === 'number') {
            const n = Number(v)
            if (!Number.isFinite(n)) throw new Error(`${p.title ?? k} must be a number`)
            next[k] = n
          } else if (p.type === 'boolean') next[k] = v === true || v === 'true'
          else next[k] = String(v).slice(0, 4000)
        }
        await options.plugins.setSettings(rec.get('id') as string, next)
        // New settings: ask again rather than wait for the cache to run out.
        options.discovery?.forget(rec.get('id') as string)
      }
      if (typeof b.enabled === 'boolean') {
        if (b.enabled) await options.plugins.enable(rec.get('id') as string, m.permissions ?? [])
        else await options.plugins.disable(rec.get('id') as string)
      }
      await rec.reload()
      res.json(aboutInLanguage(req, await sourceJson(rec)))
    })
  )

  r.post(
    '/discover/refresh',
    ...admin,
    wrap(async (_req, res) => {
      if (!options.queue) return void res.status(503).json({ error: 'The job queue is not running' })
      const job = await options.queue.enqueue(DISCOVERY_REFRESH_JOB, {})
      res.status(202).json({ jobId: job.get('id') })
    })
  )

  r.post(
    '/discover/add',
    json,
    ...admin,
    wrap(async (req, res) => {
      if (!options.queue || !options.discovery) return void res.status(503).json({ error: 'Adding books is not available' })
      const b = (req.body ?? {}) as { key?: unknown; libraryId?: unknown }
      if (typeof b.key !== 'string' || !b.key.includes(':') || b.key.length > 600) throw new Error('key is required')
      const item = options.discovery.find(b.key)
      if (!item) return void res.status(404).json({ error: 'That book is no longer offered; refresh Home and try again' })
      if (!item.download) throw new Error('This book has no file to download')
      const job = await options.queue.enqueue(DISCOVERY_ADD_JOB, { key: b.key, libraryId: typeof b.libraryId === 'string' ? b.libraryId : null })
      res.status(202).json({ jobId: job.get('id') })
    })
  )

  r.get(
    '/discover/add/:jobId',
    ...admin,
    wrap(async (req, res) => {
      const job = await Job.findByPk(String(req.params.jobId))
      if (!job || job.get('type') !== DISCOVERY_ADD_JOB) return void res.status(404).json({ error: 'Not found' })
      const state = (job.get('state') ?? {}) as { result?: { workId: string } }
      res.json({ status: job.get('status'), error: job.get('error') ?? null, workId: state.result?.workId ?? null })
    })
  )

  r.get(
    '/discover/:shelf',
    requireUser,
    wrap(async (req, res) => {
      const shelf = String(req.params.shelf)
      if (!isShelf(shelf)) return void res.status(404).json({ error: 'Unknown row' })
      const settings = await discoverySettings()
      if (!options.discovery || !settings.enabled || !(await shopsAllowed(req))) return void res.json({ shelf, items: [], problems: [], pending: false })
      const result = await options.discovery.shelf(shelf, { limit: Number(req.query.limit) || 24, adultOk: true })
      // People who aren't admins don't need to read why a shop failed.
      res.json(req.user!.get('role') === 'admin' ? result : { ...result, problems: [] })
    })
  )

  return r
}
