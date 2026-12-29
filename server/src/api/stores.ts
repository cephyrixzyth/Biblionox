import { aboutInLanguage } from '../i18n/about.js'
import express, { type Request, type Router } from 'express'
import { Op, type WhereOptions } from 'sequelize'
import { requireUser } from '../auth/index.js'
import { Edition, Holding, Library, Setting, STORES, StoreTitle, STORE_TITLE_STATUSES, Work } from '../model/index.js'
import {
  accountFor,
  accountJson,
  acknowledge,
  acknowledgement,
  assertReady,
  beginLink,
  finishLink,
  NOTICE,
  relink,
  stepJson,
  storeImportEnabled,
  storeTypes,
  unlink,
  visibleAccounts
} from '../stores/accounts.js'
import { checkAccount, queueDownloads, STORE_SYNC_JOB } from '../stores/jobs.js'
import { AUDIO_FORMAT_SETTING, DAILY_CAP_SETTING, PDF_SETTING, QUALITY_SETTING, storeSettings } from '../stores/pipeline.js'
import { titleJson } from '../stores/sync.js'
import type { V2Services } from './v2.js'
import { adminOnly, memberOnly, wrap } from './util.js'

/** Stores you can only note as "held elsewhere": nothing is imported from them. */
export const ELSEWHERE_STORES = STORES.filter((s) => !['audible', 'kobo'].includes(s))

export function storesRouter(services: V2Services): Router {
  const r = express.Router()
  const read = [express.json({ limit: '1mb' }), requireUser]
  const member = [...read, memberOnly]
  const admin = [...read, adminOnly]
  const host = () => {
    if (!services.plugins) throw new Error('Plugins are not available')
    return services.plugins
  }
  const queue = () => {
    if (!services.queue) throw new Error('Job queue is not running')
    return services.queue
  }
  const uid = (req: Request) => req.user!.get('id') as string
  const isAdmin = (req: Request) => req.user!.get('role') === 'admin'
  const mine = async (req: Request) => {
    await assertReady()
    const a = await accountFor(String(req.params.id), uid(req), isAdmin(req))
    if (!a) throw new Error('Store account not found')
    return a
  }

  r.get(
    '/stores',
    ...member,
    wrap(async (req, res) => {
      const ack = await acknowledgement()
      res.json({
        enabled: storeImportEnabled(),
        acknowledged: ack ? { at: ack.at } : null,
        notice: aboutInLanguage(req, NOTICE),
        types: storeImportEnabled() ? aboutInLanguage(req, await storeTypes()) : [],
        settings: await storeSettings(),
        elsewhere: ELSEWHERE_STORES
      })
    })
  )

  r.post(
    '/stores/acknowledge',
    ...admin,
    wrap(async (req, res) => {
      if (!storeImportEnabled()) throw new Error('Store import is switched off on this server')
      if (req.body?.accept !== true) throw new Error('Tick the box to say you have read the notice')
      await acknowledge(uid(req))
      res.json({ acknowledged: await acknowledgement() })
    })
  )

  r.put(
    '/stores/settings',
    ...admin,
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as Record<string, unknown>
      if (b.dailyCap !== undefined) {
        const n = Number(b.dailyCap)
        if (!Number.isInteger(n) || n < 1 || n > 500) throw new Error('The daily limit must be a whole number from 1 to 500')
        await Setting.upsert({ key: DAILY_CAP_SETTING, value: String(n) })
      }
      if (b.audioFormat !== undefined) {
        if (!['m4b', 'mp3'].includes(String(b.audioFormat))) throw new Error('Audio format must be m4b or mp3')
        await Setting.upsert({ key: AUDIO_FORMAT_SETTING, value: String(b.audioFormat) })
      }
      if (b.quality !== undefined) {
        if (!['high', 'normal'].includes(String(b.quality))) throw new Error('Quality must be high or normal')
        await Setting.upsert({ key: QUALITY_SETTING, value: String(b.quality) })
      }
      if (b.companionPdf !== undefined) await Setting.upsert({ key: PDF_SETTING, value: b.companionPdf ? 'true' : 'false' })
      res.json(await storeSettings())
    })
  )

  r.get(
    '/stores/types/:pluginId/regions',
    ...member,
    wrap(async (req, res) => {
      await assertReady()
      const id = String(req.params.pluginId)
      if (!(await storeTypes()).some((t) => t.pluginId === id)) return void res.status(404).json({ error: 'Store not found' })
      let regions: { code: string; name: string }[] = []
      try {
        regions = await host().invoke(id, 'store', 'regions', [])
      } catch {
        // A store with one global library has no regions.
      }
      res.json({ regions })
    })
  )

  r.get(
    '/stores/accounts',
    ...member,
    wrap(async (req, res) => {
      await assertReady()
      res.json({ accounts: await Promise.all((await visibleAccounts(uid(req), isAdmin(req))).map(accountJson)) })
    })
  )

  r.post(
    '/stores/accounts',
    ...member,
    wrap(async (req, res) => {
      const { account, step } = await beginLink(host(), uid(req), req.body ?? {})
      res.status(201).json({ account: await accountJson(account), step: stepJson(step) })
    })
  )

  r.post(
    '/stores/accounts/:id/link',
    ...member,
    wrap(async (req, res) => {
      const account = await mine(req)
      const b = (req.body ?? {}) as { pastedUrl?: unknown; poll?: unknown }
      const step = await finishLink(host(), account, { pastedUrl: typeof b.pastedUrl === 'string' ? b.pastedUrl : undefined, poll: !!b.poll })
      if (step.kind === 'done') await queue().enqueue(STORE_SYNC_JOB, { accountId: account.get('id') })
      res.json({ account: await accountJson(account), step: stepJson(step) })
    })
  )

  r.post(
    '/stores/accounts/:id/relink',
    ...member,
    wrap(async (req, res) => {
      const account = await mine(req)
      res.json({ account: await accountJson(account), step: stepJson(await relink(host(), account)) })
    })
  )

  r.put(
    '/stores/accounts/:id',
    ...member,
    wrap(async (req, res) => {
      const account = await mine(req)
      const b = (req.body ?? {}) as Record<string, unknown>
      if (typeof b.name === 'string' && b.name.trim()) account.set('name', b.name.trim().slice(0, 255))
      if (b.libraryId !== undefined) {
        if (b.libraryId && !(await Library.findByPk(String(b.libraryId)))) throw new Error('Library not found')
        account.set('libraryId', b.libraryId || null)
      }
      if (b.scan !== undefined) account.set('scan', !!b.scan)
      if (b.autoDownload !== undefined) account.set('autoDownload', !!b.autoDownload)
      if (Array.isArray(b.regions)) account.set('regions', b.regions.map(String).filter((x) => /^[a-z]{2}$/.test(x)))
      await account.save()
      res.json(await accountJson(account))
    })
  )

  r.delete(
    '/stores/accounts/:id',
    ...member,
    wrap(async (req, res) => {
      const account = await mine(req)
      const busy = await StoreTitle.count({ where: { accountId: account.get('id'), status: { [Op.in]: ['downloading', 'unlocking', 'filing'] } } })
      if (busy) throw new Error('Wait for the downloads in progress to finish first')
      res.json(await unlink(services.plugins, account, { keepTitles: req.query.keepTitles === '1' }))
    })
  )

  r.post(
    '/stores/accounts/:id/sync',
    ...member,
    wrap(async (req, res) => {
      const account = await mine(req)
      if (account.get('status') !== 'linked') throw new Error('Link the account again first')
      const job = await queue().enqueue(STORE_SYNC_JOB, { accountId: account.get('id') })
      res.status(202).json({ jobId: job.get('id') })
    })
  )

  r.post(
    '/stores/accounts/:id/check',
    ...member,
    wrap(async (req, res) => {
      const account = await mine(req)
      res.json({ checks: await checkAccount(host(), account) })
    })
  )

  r.get(
    '/stores/titles',
    ...member,
    wrap(async (req, res) => {
      await assertReady()
      const accounts = (await visibleAccounts(uid(req), isAdmin(req))).map((a) => a.get('id') as string)
      const q = req.query
      const wanted = q.accountId ? accounts.filter((a) => a === String(q.accountId)) : accounts
      const where: WhereOptions = { accountId: { [Op.in]: wanted } }
      if (q.status && (STORE_TITLE_STATUSES as readonly string[]).includes(String(q.status))) Object.assign(where, { status: String(q.status) })
      if (q.kind && ['ebook', 'audiobook', 'podcast'].includes(String(q.kind))) Object.assign(where, { kind: String(q.kind) })
      if (typeof q.q === 'string' && q.q.trim()) Object.assign(where, { title: { [Op.like]: `%${q.q.trim().replace(/[%_]/g, '')}%` } })
      const limit = Math.min(500, Math.max(1, Number(q.limit) || 100))
      const offset = Math.max(0, Number(q.offset) || 0)
      const { rows, count } = await StoreTitle.findAndCountAll({ where, order: [['purchasedAt', 'DESC'], ['title', 'ASC']], limit, offset })
      res.json({ titles: rows.map(titleJson), total: count })
    })
  )

  r.post(
    '/stores/titles/download',
    ...member,
    wrap(async (req, res) => {
      await assertReady()
      const accounts = (await visibleAccounts(uid(req), isAdmin(req))).map((a) => a.get('id') as string)
      const b = (req.body ?? {}) as { ids?: unknown; accountId?: unknown; all?: unknown }
      let ids: string[]
      if (b.all && typeof b.accountId === 'string' && accounts.includes(b.accountId)) {
        ids = (await StoreTitle.findAll({ where: { accountId: b.accountId, status: 'new', downloadable: true }, attributes: ['id'] })).map((t) => t.get('id') as string)
      } else if (Array.isArray(b.ids)) {
        ids = (await StoreTitle.findAll({ where: { id: { [Op.in]: b.ids.map(String) }, accountId: { [Op.in]: accounts } }, attributes: ['id'] })).map((t) => t.get('id') as string)
      } else throw new Error('Say which titles to download')
      res.status(202).json({ queued: await queueDownloads(queue(), ids) })
    })
  )

  r.post(
    '/stores/titles/:id/exclude',
    ...member,
    wrap(async (req, res) => {
      await assertReady()
      const t = await StoreTitle.findByPk(String(req.params.id))
      if (!t || !(await accountFor(t.get('accountId') as string, uid(req), isAdmin(req)))) return void res.status(404).json({ error: 'Title not found' })
      const exclude = req.body?.excluded !== false
      if (exclude && ['queued', 'downloading', 'unlocking', 'filing'].includes(t.get('status') as string)) throw new Error('It is being downloaded right now')
      if (exclude) t.set('status', 'excluded')
      else if (t.get('status') === 'excluded') t.set('status', t.get('localHoldingId') ? 'imported' : t.get('downloadable') ? 'new' : 'unavailable')
      await t.save()
      res.json(titleJson(t))
    })
  )

  // "Held elsewhere": a note that you own a book in a store nothing is imported from.
  r.post(
    '/stores/elsewhere',
    ...member,
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { workId?: unknown; store?: unknown; format?: unknown }
      const store = String(b.store ?? '')
      if (!(ELSEWHERE_STORES as readonly string[]).includes(store)) throw new Error('Pick a store')
      const format = b.format === 'audiobook' ? 'audiobook' : 'ebook'
      const work = await Work.findByPk(String(b.workId ?? ''))
      if (!work) return void res.status(404).json({ error: 'Book not found' })
      const editions = await Edition.findAll({ where: { workId: work.get('id'), format } })
      const already = editions.length ? await Holding.findOne({ where: { kind: 'store', store, editionId: { [Op.in]: editions.map((e) => e.get('id') as string) } } }) : null
      if (already) return void res.json({ holdingId: already.get('id') })
      const edition = editions[0] ?? (await Edition.create({ workId: work.get('id'), format }))
      const h = await Holding.create({ kind: 'store', store, editionId: edition.get('id') })
      res.status(201).json({ holdingId: h.get('id') })
    })
  )

  r.delete(
    '/stores/elsewhere/:holdingId',
    ...member,
    wrap(async (req, res) => {
      const h = await Holding.findByPk(String(req.params.holdingId))
      if (!h || h.get('kind') !== 'store' || !(ELSEWHERE_STORES as readonly string[]).includes(h.get('store') as string)) return void res.status(404).json({ error: 'Not found' })
      await h.destroy()
      res.status(204).end()
    })
  )

  return r
}
