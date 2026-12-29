import express, { type NextFunction, type Request, type Response, type Router } from 'express'
import type { Sequelize } from 'sequelize'
import { MASK } from '../acquisition/secrets.js'
import { requestAccess } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { browse, cleanOrder, CATALOGUE_JOB, openPicture, ownedAmong, picture, saveCatalogue } from '../catalogues/service.js'
import type { CataloguePage } from '../catalogues/parse.js'
import { mayUpload } from '../housekeeping/uploads.js'
import { UUID } from '../ids.js'
import type { JobQueue } from '../jobs/queue.js'
import { Catalogue, Job } from '../model/index.js'
import { adminOnly, wrap } from './util.js'

/** Other book catalogues (OPDS): admins list them, others browse them, and those who may add files add from them. */
export function cataloguesRouter(options: { sequelize: Sequelize; queue?: JobQueue }): Router {
  const r = express.Router()
  const json = express.json({ limit: '100kb' })
  const admin = [requireUser, adminOnly]
  // Nobody has rated what is in there, so people with an age limit or in kids mode don't get it.
  const allowed = async (req: Request) => {
    const a = await requestAccess(req)
    return !a.kidsMode && a.maxAge === null
  }
  const member = [
    requireUser,
    (req: Request, res: Response, next: NextFunction) => {
      allowed(req).then((ok) => (ok ? next() : void res.status(403).json({ error: 'Not allowed for this account' })), next)
    }
  ]
  const find = async (req: Request) => {
    const c = UUID.test(String(req.params.id)) ? await Catalogue.findByPk(String(req.params.id)) : null
    if (!c) throw Object.assign(new Error('Not found'), { status: 404 })
    return c
  }
  const catalogueJson = (req: Request, c: Catalogue) => ({
    id: c.get('id'),
    name: c.get('name'),
    ...(req.user!.get('role') === 'admin' ? { url: c.get('url'), username: c.get('username') ?? '', password: c.get('password') ? MASK : '' } : {})
  })
  const pageJson = async (req: Request, c: Catalogue, page: CataloguePage) => {
    const owned = await ownedAmong(page.books, await requestAccess(req))
    return {
      ...page,
      search: page.search?.template ?? page.search?.description ?? null,
      // A cover the browser can't load by itself comes through this server.
      books: page.books.map((b) => ({ ...b, coverThrough: !!b.cover && !openPicture(c, b.cover), workId: owned.get(b) ?? null }))
    }
  }

  r.get(
    '/catalogues',
    requireUser,
    wrap(async (req, res) => {
      if (!(await allowed(req))) return void res.json({ allowed: false, mayAdd: false, catalogues: [] })
      res.json({ allowed: true, mayAdd: await mayUpload(req.user!), catalogues: (await Catalogue.findAll({ order: [['name', 'ASC']] })).map((c) => catalogueJson(req, c)) })
    })
  )
  r.post(
    '/catalogues',
    json,
    ...admin,
    wrap(async (req, res) => {
      const { catalogue } = await saveCatalogue((req.body ?? {}) as Record<string, unknown>)
      res.status(201).json(catalogueJson(req, catalogue))
    })
  )
  r.patch(
    '/catalogues/:id',
    json,
    ...admin,
    wrap(async (req, res) => {
      const { catalogue } = await saveCatalogue((req.body ?? {}) as Record<string, unknown>, await find(req))
      res.json(catalogueJson(req, catalogue))
    })
  )
  r.delete(
    '/catalogues/:id',
    ...admin,
    wrap(async (req, res) => {
      await (await find(req)).destroy()
      res.status(204).end()
    })
  )

  r.get(
    '/catalogues/:id/page',
    ...member,
    wrap(async (req, res) => {
      const c = await find(req)
      const q = (name: string) => (typeof req.query[name] === 'string' ? (req.query[name] as string) : undefined)
      res.json(await pageJson(req, c, await browse(c, { at: q('at'), words: q('q')?.trim().slice(0, 200), template: q('search') })))
    })
  )
  r.get(
    '/catalogues/:id/cover',
    ...member,
    wrap(async (req, res) => {
      const got = await picture(await find(req), String(req.query.at ?? ''))
      res.setHeader('Cache-Control', 'private, max-age=86400')
      res.type(got.type).send(got.data)
    })
  )

  // Downloading takes a while, so it is a job; the answer says which.
  r.post(
    '/catalogues/:id/add',
    json,
    ...member,
    wrap(async (req, res) => {
      if (!(await mayUpload(req.user!))) return void res.status(403).json({ error: 'Not allowed for this account' })
      if (!options.queue) return void res.status(503).json({ error: 'The job queue is not running' })
      const c = await find(req)
      const body = (req.body ?? {}) as Record<string, unknown>
      const libraryId = typeof body.libraryId === 'string' && UUID.test(body.libraryId) ? body.libraryId : null
      const job = await options.queue.enqueue(CATALOGUE_JOB, { catalogueId: c.get('id'), userId: req.user!.get('id'), libraryId, ...cleanOrder(body) })
      res.status(202).json({ jobId: job.get('id') })
    })
  )
  r.get(
    '/catalogues/jobs/:id',
    ...member,
    wrap(async (req, res) => {
      const job = UUID.test(String(req.params.id)) ? await Job.findByPk(String(req.params.id)) : null
      if (!job || job.get('type') !== CATALOGUE_JOB || (job.get('payload') as { userId?: string }).userId !== req.user!.get('id')) return void res.status(404).json({ error: 'Not found' })
      res.json({ status: job.get('status'), error: job.get('error') ?? null, workId: ((job.get('state') ?? {}) as { workId?: string }).workId ?? null })
    })
  )
  return r
}
