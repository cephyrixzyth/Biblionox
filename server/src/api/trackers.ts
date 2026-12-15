import { canSeeWork, requestAccess } from '../auth/access.js'
import express, { type Request, type Response, type Router } from 'express'
import type { TrackerMatch, TrackerQuery } from '@biblionox/sdk'
import { Op } from 'sequelize'
import { requireUser } from '../auth/index.js'
import { loadWork } from '../library/work-query.js'
import { HistoryPending, TrackerAccount, TrackerLink, WorkSeries, type TrackerOptions } from '../model/index.js'
import { accountJson, beginLink, callTracker, finishLink, trackerManifest, trackerTypes } from '../trackers/accounts.js'
import { applyPending, importHistory } from '../trackers/history.js'
import { TRACKER_SYNC_JOB } from '../trackers/jobs.js'
import type { V2Services } from './v2.js'
import { errorAnswer } from './util.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

class NotFound extends Error {}

const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response) => {
    fn(req, res).catch((err) => {
      if (res.headersSent) return
      if (err instanceof NotFound) return void res.status(404).json({ error: err.message })
      const answer = errorAnswer(err)
      if (answer.internal) console.error(`${req.method} ${req.path} failed`, err)
      res.status(answer.status).json({ error: answer.message })
    })
  }

const linkJson = (l: TrackerLink) => ({
  id: l.get('id'),
  subjectType: l.get('subjectType'),
  subjectId: l.get('subjectId'),
  status: l.get('status'),
  remoteId: l.get('remoteId'),
  url: l.get('url'),
  title: l.get('title'),
  candidates: l.get('candidates') ?? [],
  lastSent: l.get('lastSent'),
  lastSentAt: l.get('lastSentAt')
})

/**
 * Reading trackers (Hardcover, AniList, MyAnimeList, MangaUpdates), highlight services (Readwise)
 * and reading history imports. Every person links and sees only their own accounts.
 */
export function trackersRouter(services: V2Services): Router {
  const r = express.Router()
  r.use('/trackers', express.json({ limit: '1mb' }))
  // Exports run to a few MB for big libraries.
  r.use('/history', requireUser, express.json({ limit: '30mb' }), express.text({ type: ['text/csv', 'text/plain'], limit: '30mb' }))
  const host = () => {
    if (!services.plugins) throw new Error('Plugins are not available')
    return services.plugins
  }
  const own = async (req: Request) => {
    const id = String(req.params.id)
    const a = UUID.test(id) ? await TrackerAccount.findOne({ where: { id, userId: req.user!.get('id') } }) : null
    if (!a) throw new NotFound('Account not found')
    return a
  }

  r.get(
    '/trackers/types',
    requireUser,
    wrap(async (_req, res) => {
      res.json({ types: await trackerTypes() })
    })
  )

  r.get(
    '/trackers/accounts',
    requireUser,
    wrap(async (req, res) => {
      const rows = await TrackerAccount.findAll({ where: { userId: req.user!.get('id') }, order: [['createdAt', 'ASC']] })
      const accounts = []
      for (const a of rows) {
        const counts = { linked: await TrackerLink.count({ where: { accountId: a.get('id'), status: 'linked' } }), unmatched: await TrackerLink.count({ where: { accountId: a.get('id'), status: 'unmatched' } }) }
        accounts.push({ ...(await accountJson(a)), links: counts })
      }
      res.json({ accounts })
    })
  )

  // Starts linking. Token and password services finish at once; others return a step to follow.
  r.post(
    '/trackers/accounts',
    requireUser,
    wrap(async (req, res) => {
      const { pluginId, settings, redirectUri } = (req.body ?? {}) as { pluginId?: string; settings?: Record<string, unknown>; redirectUri?: string }
      if (!pluginId || !(await trackerManifest(pluginId))) throw new Error('Choose a tracker')
      const { account, step } = await beginLink(host(), req.user!.get('id') as string, pluginId, settings ?? {}, undefined, redirectUri)
      res.status(201).json({ account: await accountJson(account), step })
    })
  )

  r.post(
    '/trackers/accounts/:id/finish',
    requireUser,
    wrap(async (req, res) => {
      const account = await own(req)
      const { pastedUrl, token } = (req.body ?? {}) as { pastedUrl?: string; token?: string }
      const step = await finishLink(host(), account, { pastedUrl, token })
      res.json({ account: await accountJson(account), step })
    })
  )

  // Links again (new token, new password, or the sign-in ran out).
  r.post(
    '/trackers/accounts/:id/relink',
    requireUser,
    wrap(async (req, res) => {
      const account = await own(req)
      const { account: a, step } = await beginLink(host(), req.user!.get('id') as string, account.get('pluginId') as string, req.body?.settings ?? {}, account.get('id') as string, req.body?.redirectUri)
      res.json({ account: await accountJson(a), step })
    })
  )

  r.patch(
    '/trackers/accounts/:id',
    requireUser,
    wrap(async (req, res) => {
      const account = await own(req)
      const input = (req.body?.options ?? {}) as Record<string, unknown>
      const options: TrackerOptions = { ...((account.get('options') as TrackerOptions) ?? {}) }
      for (const k of ['push', 'pull', 'ratings', 'highlights'] as const) if (typeof input[k] === 'boolean') options[k] = input[k] as boolean
      account.set('options', options)
      await account.save()
      res.json(await accountJson(account))
    })
  )

  r.delete(
    '/trackers/accounts/:id',
    requireUser,
    wrap(async (req, res) => {
      const account = await own(req)
      await TrackerLink.destroy({ where: { accountId: account.get('id') } })
      await account.destroy()
      res.status(204).end()
    })
  )

  r.post(
    '/trackers/accounts/:id/test',
    requireUser,
    wrap(async (req, res) => {
      const account = await own(req)
      const out = await callTracker<{ ok: boolean; account?: string; message?: string }>(host(), account, 'test')
      if (out.account && out.account !== account.get('name')) {
        account.set('name', out.account)
        await account.save()
      }
      if (account.get('status') === 'sign-in' && out.ok) {
        account.set({ status: 'linked', lastError: null })
        await account.save()
      }
      res.json({ ok: out.ok, account: out.account ?? null, message: out.message ?? null })
    })
  )

  // Syncs now. "full" looks at every book again, not only what changed since the last sync.
  r.post(
    '/trackers/accounts/:id/sync',
    requireUser,
    wrap(async (req, res) => {
      const account = await own(req)
      if (!services.queue) throw new Error('Job queue is not running')
      if (account.get('status') !== 'linked') throw new Error('Link the account first')
      const job = await services.queue.enqueue(TRACKER_SYNC_JOB, { accountId: account.get('id'), full: req.body?.full === true })
      res.status(202).json({ jobId: job.get('id') })
    })
  )

  r.get(
    '/trackers/accounts/:id/links',
    requireUser,
    wrap(async (req, res) => {
      const account = await own(req)
      const status = typeof req.query.status === 'string' ? req.query.status : undefined
      const rows = await TrackerLink.findAll({ where: { accountId: account.get('id'), ...(status ? { status } : {}) }, order: [['title', 'ASC']], limit: 1000 })
      res.json({ links: rows.map(linkJson) })
    })
  )

  // Searches the service again for a book that didn't link (with another title, say).
  r.post(
    '/trackers/accounts/:id/links/:linkId/search',
    requireUser,
    wrap(async (req, res) => {
      const account = await own(req)
      const link = await TrackerLink.findOne({ where: { id: String(req.params.linkId), accountId: account.get('id') } })
      if (!link) throw new NotFound('Link not found')
      const title = typeof req.body?.title === 'string' && req.body.title.trim() ? req.body.title.trim() : (link.get('title') as string)
      const kind = link.get('subjectType') === 'series' ? 'manga' : 'book'
      const query: TrackerQuery = { title, series: kind === 'manga' ? title : undefined, kind }
      const matches = await callTracker<TrackerMatch[]>(host(), account, 'search', [query])
      link.set('candidates', matches.slice(0, 8))
      await link.save()
      res.json(linkJson(link))
    })
  )

  // Picks the entry on the service by hand, or stops syncing this book.
  r.put(
    '/trackers/accounts/:id/links/:linkId',
    requireUser,
    wrap(async (req, res) => {
      const account = await own(req)
      const link = await TrackerLink.findOne({ where: { id: String(req.params.linkId), accountId: account.get('id') } })
      if (!link) throw new NotFound('Link not found')
      const { remoteId, ignore, url } = (req.body ?? {}) as { remoteId?: string; ignore?: boolean; url?: string }
      if (ignore) link.set({ status: 'ignored' })
      else if (typeof remoteId === 'string' && remoteId.trim()) {
        const pick = ((link.get('candidates') as TrackerMatch[]) ?? []).find((c) => c.remoteId === remoteId.trim())
        link.set({ status: 'linked', remoteId: remoteId.trim().slice(0, 120), url: (pick?.url ?? url ?? null)?.slice(0, 500) ?? null, lastSent: null, lastSentAt: null })
      } else link.set({ status: 'unmatched', remoteId: null, lastSent: null, lastSentAt: null })
      await link.save()
      res.json(linkJson(link))
    })
  )

  // The person's links for one book (and its series), for the book page.
  r.get(
    '/works/:id/trackers',
    requireUser,
    wrap(async (req, res) => {
      const id = String(req.params.id)
      if (!UUID.test(id) || !(await canSeeWork(await requestAccess(req), id))) throw new NotFound('Work not found')
      await loadWork(id).catch(() => {
        throw new NotFound('Work not found')
      })
      const accounts = await TrackerAccount.findAll({ where: { userId: req.user!.get('id') } })
      const seriesIds = (await WorkSeries.findAll({ where: { workId: id } })).map((l) => l.get('seriesId') as string)
      const links = accounts.length
        ? await TrackerLink.findAll({
            where: {
              accountId: { [Op.in]: accounts.map((a) => a.get('id') as string) },
              [Op.or]: [{ subjectType: 'work', subjectId: id }, ...(seriesIds.length ? [{ subjectType: 'series', subjectId: { [Op.in]: seriesIds } }] : [])]
            }
          })
        : []
      const out = []
      for (const a of accounts) {
        const l = links.find((x) => x.get('accountId') === a.get('id'))
        out.push({ accountId: a.get('id'), service: (await accountJson(a)).service, link: l ? linkJson(l) : null })
      }
      res.json({ trackers: out })
    })
  )

  // Goodreads or StoryGraph export: CSV as the body (text/csv), or JSON { csv, overwrite }.
  r.post(
    '/history/import',
    requireUser,
    wrap(async (req, res) => {
      const csv = typeof req.body === 'string' ? req.body : (req.body?.csv as string | undefined)
      if (!csv?.trim()) throw new Error('Choose the CSV file from your Goodreads or StoryGraph export')
      const overwrite = req.query.overwrite === '1' || req.body?.overwrite === true
      res.json(await importHistory(req.user!.get('id') as string, csv, { overwrite }))
    })
  )

  r.get(
    '/history/pending',
    requireUser,
    wrap(async (req, res) => {
      const rows = await HistoryPending.findAll({ where: { userId: req.user!.get('id'), workId: null }, order: [['title', 'ASC']], limit: 5000 })
      res.json({
        pending: rows.map((p) => ({ id: p.get('id'), source: p.get('source'), title: p.get('title'), author: p.get('author'), isbn: p.get('isbn'), data: p.get('data') }))
      })
    })
  )

  r.post(
    '/history/pending/apply',
    requireUser,
    wrap(async (req, res) => {
      res.json({ applied: await applyPending(req.user!.get('id') as string) })
    })
  )

  r.delete(
    '/history/pending/:id',
    requireUser,
    wrap(async (req, res) => {
      const id = String(req.params.id)
      const n = UUID.test(id) ? await HistoryPending.destroy({ where: { id, userId: req.user!.get('id') } }) : 0
      if (!n) throw new NotFound('Not found')
      res.status(204).end()
    })
  )

  return r
}

