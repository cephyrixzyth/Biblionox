import express, { type NextFunction, type Request, type Response, type Router } from 'express'
import { Op, type Sequelize } from 'sequelize'
import { articleAt, ARTICLE_JOB, pageAddress } from '../articles/save.js'
import { canSeeWork, filterVisibleWorkIds, requestAccess } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { mayUpload } from '../housekeeping/uploads.js'
import { UUID } from '../ids.js'
import type { JobQueue } from '../jobs/queue.js'
import { Job, Serial, SerialChapter, WebArticle, Work } from '../model/index.js'
import { SERIAL_JOB } from '../serials/jobs.js'
import { cleanSerial, followSerial, lookAt } from '../serials/service.js'
import { wrap } from './util.js'

const iso = (d: unknown) => (d ? new Date(d as Date).toISOString() : null)

/** Books made from the web: saved articles, and serials followed by their feed. */
export function webRouter(options: { sequelize: Sequelize; queue?: JobQueue }): Router {
  const r = express.Router()
  const json = express.json({ limit: '100kb' })
  // The same people who may add files may add from the web.
  const adder = async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!(await mayUpload(req.user!))) return void res.status(403).json({ error: 'Not allowed for this account' })
      next()
    } catch (err) {
      next(err)
    }
  }
  const guard = [requireUser, adder]
  const me = (req: Request) => req.user!.get('id') as string
  const isAdmin = (req: Request) => req.user!.get('role') === 'admin'

  r.get(
    '/articles',
    requireUser,
    wrap(async (req, res) => {
      const rows = await WebArticle.findAll({ order: [['createdAt', 'DESC']], limit: 200 })
      const ids = await filterVisibleWorkIds(await requestAccess(req), [...new Set(rows.map((a) => a.get('workId') as string))])
      const titles = new Map((await Work.findAll({ where: { id: { [Op.in]: ids } }, attributes: ['id', 'title'] })).map((w) => [w.get('id') as string, w.get('title') as string]))
      res.json({
        allowed: await mayUpload(req.user!),
        articles: rows.filter((a) => titles.has(a.get('workId') as string)).slice(0, 50).map((a) => ({ workId: a.get('workId'), title: titles.get(a.get('workId') as string), url: a.get('url'), site: a.get('site'), savedAt: iso(a.get('createdAt')) }))
      })
    })
  )

  // Fetching a page and its pictures takes a while, so it is a job; the answer says which.
  r.post(
    '/articles',
    json,
    ...guard,
    wrap(async (req, res) => {
      if (!options.queue) return void res.status(503).json({ error: 'Saving articles is not available' })
      const url = pageAddress(req.body?.url)
      const known = await articleAt(url)
      if (known && (await canSeeWork(await requestAccess(req), known.get('workId') as string))) return void res.json({ workId: known.get('workId') })
      const libraryId = typeof req.body?.libraryId === 'string' && UUID.test(req.body.libraryId) ? req.body.libraryId : null
      const job = await options.queue.enqueue(ARTICLE_JOB, { url, userId: me(req), libraryId })
      res.status(202).json({ jobId: job.get('id') })
    })
  )
  r.get(
    '/articles/jobs/:id',
    ...guard,
    wrap(async (req, res) => {
      const job = UUID.test(String(req.params.id)) ? await Job.findByPk(String(req.params.id)) : null
      if (!job || job.get('type') !== ARTICLE_JOB || ((job.get('payload') as { userId?: string }).userId !== me(req) && !isAdmin(req))) return void res.status(404).json({ error: 'Not found' })
      res.json({ status: job.get('status'), error: job.get('error') ?? null, workId: ((job.get('state') ?? {}) as { workId?: string }).workId ?? null })
    })
  )

  const mayChange = (req: Request, s: Serial) => isAdmin(req) || s.get('addedBy') === me(req)
  const serialJson = async (req: Request, s: Serial) => {
    const serialId = s.get('id')
    return {
      id: serialId,
      workId: s.get('workId') ?? null,
      title: s.get('title'),
      author: s.get('author') ?? null,
      feedUrl: s.get('feedUrl'),
      siteUrl: s.get('siteUrl') ?? null,
      pages: s.get('pages'),
      paused: s.get('paused'),
      checkEveryHours: s.get('checkEveryHours'),
      chapters: await SerialChapter.count({ where: { serialId, status: { [Op.ne]: 'new' } } }),
      excerpts: await SerialChapter.count({ where: { serialId, status: 'excerpt' } }),
      waiting: await SerialChapter.count({ where: { serialId, status: 'new' } }),
      lastCheckedAt: iso(s.get('lastCheckedAt')),
      nextCheckAt: s.get('paused') ? null : iso(s.get('nextCheckAt')),
      error: s.get('lastError') ?? null,
      mine: mayChange(req, s)
    }
  }
  const find = async (req: Request): Promise<Serial> => {
    const s = UUID.test(String(req.params.id)) ? await Serial.findByPk(String(req.params.id)) : null
    if (!s || !mayChange(req, s)) throw Object.assign(new Error('Not found'), { status: 404 })
    return s
  }

  r.get(
    '/serials',
    requireUser,
    wrap(async (req, res) => {
      const access = await requestAccess(req)
      const all = await Serial.findAll({ order: [['title', 'ASC']] })
      const visible = new Set(await filterVisibleWorkIds(access, all.map((s) => s.get('workId') as string | null).filter((id): id is string => !!id)))
      const shown = all.filter((s) => (s.get('workId') ? visible.has(s.get('workId') as string) : mayChange(req, s)))
      res.json({ allowed: await mayUpload(req.user!), serials: await Promise.all(shown.map((s) => serialJson(req, s))) })
    })
  )
  r.post(
    '/serials/look',
    json,
    ...guard,
    wrap(async (req, res) => {
      const look = await lookAt(req.body?.url)
      res.json({ ...look, followed: !!look.followed })
    })
  )
  r.post(
    '/serials',
    json,
    ...guard,
    wrap(async (req, res) => {
      const s = await followSerial((req.body ?? {}) as Record<string, unknown>, me(req))
      await options.queue?.enqueue(SERIAL_JOB, { serialId: s.get('id') })
      res.status(201).json(await serialJson(req, s))
    })
  )
  r.patch(
    '/serials/:id',
    json,
    ...guard,
    wrap(async (req, res) => {
      const s = await find(req)
      const { pages, paused, checkEveryHours } = cleanSerial((req.body ?? {}) as Record<string, unknown>)
      s.set({ ...(pages ? { pages } : {}), ...(checkEveryHours ? { checkEveryHours, nextCheckAt: new Date() } : {}), ...(paused === undefined ? {} : { paused }) })
      await s.save()
      res.json(await serialJson(req, s))
    })
  )
  r.post(
    '/serials/:id/check',
    ...guard,
    wrap(async (req, res) => {
      const s = await find(req)
      if (options.queue && !(await Job.count({ where: { type: SERIAL_JOB, status: 'queued', payload: JSON.stringify({ serialId: s.get('id') }) } }))) await options.queue.enqueue(SERIAL_JOB, { serialId: s.get('id') })
      res.status(202).json(await serialJson(req, s))
    })
  )
  // Stops following. The book stays, as it is now.
  r.delete(
    '/serials/:id',
    ...guard,
    wrap(async (req, res) => {
      await (await find(req)).destroy()
      res.status(204).end()
    })
  )
  return r
}
