import { existsSync } from 'node:fs'
import express, { type Request, type Router } from 'express'
import { canSeeWork, requestAccess } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { UUID } from '../ids.js'
import { markPart, partsOf, saveParts, workOfPart } from '../library/work-parts.js'
import { Work } from '../model/index.js'
import { epubChapters } from '../reading/epub-text.js'
import { epubFilesOf } from './reading.js'
import { adminOnly, wrap } from './util.js'

/** The stories inside a book: /api/v2/works/:id/parts. */
export function workPartsRouter(): Router {
  const r = express.Router()
  const json = express.json({ limit: '512kb' })
  const me = (req: Request) => req.user!.get('id') as string
  const seen = async (req: Request, id: string) => UUID.test(id) && (await canSeeWork(await requestAccess(req), id))

  r.get(
    '/works/:id/parts',
    requireUser,
    wrap(async (req, res) => {
      const id = String(req.params.id)
      if (!(await seen(req, id))) return void res.status(404).json({ error: 'Not found' })
      res.json({ parts: await partsOf(id, me(req)) })
    })
  )
  // What the ebook's table of contents lists, to start the list from.
  r.get(
    '/works/:id/parts/found',
    requireUser,
    adminOnly,
    wrap(async (req, res) => {
      const id = String(req.params.id)
      if (!(await seen(req, id))) return void res.status(404).json({ error: 'Not found' })
      const file = (await epubFilesOf(id, await requestAccess(req)))[0]?.get('path') as string | undefined
      if (!file || !existsSync(file)) return void res.json({ titles: [] })
      const language = ((await Work.findByPk(id, { attributes: ['language'] }))?.get('language') as string | null) || 'en'
      res.json({ titles: [...new Set(epubChapters(file, language).filter((c) => !c.skip).map((c) => c.title))].slice(0, 500) })
    })
  )
  r.put(
    '/works/:id/parts',
    json,
    requireUser,
    adminOnly,
    wrap(async (req, res) => {
      const id = String(req.params.id)
      if (!(await seen(req, id))) return void res.status(404).json({ error: 'Not found' })
      await saveParts(Work.sequelize!, id, req.body?.parts)
      res.json({ parts: await partsOf(id, me(req)) })
    })
  )
  r.put(
    '/parts/:id/read',
    json,
    requireUser,
    wrap(async (req, res) => {
      const work = await workOfPart(String(req.params.id))
      if (!work || !(await seen(req, work))) return void res.status(404).json({ error: 'Not found' })
      await markPart(String(req.params.id), me(req), req.body?.read)
      res.json({ parts: await partsOf(work, me(req)) })
    })
  )
  return r
}
