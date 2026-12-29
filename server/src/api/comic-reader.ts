import { existsSync } from 'node:fs'
import express, { type Request, type Response, type Router } from 'express'
import { canSeeFile, canSeeHolding, requestAccess } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { pageWords } from '../comics/page-words.js'
import { comicPage, comicPageCount } from '../comics/pages.js'
import { COMIC_EXT } from '../library/media-types.js'
import { File } from '../model/index.js'
import { UUID } from '../ids.js'
import { aiConfig, completer } from '../reading/ai.js'
import { neighboursFor } from '../reading/comic-neighbours.js'
import { resetView, saveView, viewFor } from '../reading/comic-view.js'
import { wrap } from './util.js'
import type { V2Services } from './v2.js'

/** A demo server's guest account can look but not keep anything. */
function notGuest(req: Request, res: Response): boolean {
  if (req.user!.get('role') !== 'guest') return true
  res.status(403).json({ error: 'Not allowed for this account' })
  return false
}

/** What the browser's comic reader needs beyond the file itself. */
export function comicReaderRouter(services: V2Services = {}): Router {
  const r = express.Router()
  const json = express.json({ limit: '50kb' })
  const me = (req: Request) => req.user!.get('id') as string

  /** The holding asked for, if this person may see it; otherwise answers 404. */
  async function holding(req: Request, res: Response): Promise<string | null> {
    const id = String(req.params.id)
    if (UUID.test(id) && (await canSeeHolding(await requestAccess(req), id))) return id
    res.status(404).json({ error: 'Not found' })
    return null
  }

  /** The comic file asked for, if this person may see it and it is there to read. */
  async function archive(req: Request, res: Response): Promise<string | null> {
    const id = String(req.params.id)
    const file = UUID.test(id) && (await canSeeFile(await requestAccess(req), id)) ? await File.findByPk(id) : null
    const p = file?.get('path') as string | undefined
    if (p && COMIC_EXT.includes(p.split('.').pop()!.toLowerCase()) && existsSync(p)) return p
    res.status(404).json({ error: 'Not found' })
    return null
  }

  // A large comic read a page at a time. An archive this can't read answers 422, and the reader
  // downloads the whole file as before.
  const paged = (fn: (path: string, req: Request, res: Response) => Promise<unknown>) =>
    wrap(async (req, res) => {
      const p = await archive(req, res)
      if (!p) return
      try {
        await fn(p, req, res)
      } catch (e) {
        console.warn(`Could not read pages of ${p}:`, (e as Error).message)
        res.status(422).json({ error: 'This comic cannot be read a page at a time' })
      }
    })

  r.get(
    '/files/:id/pages',
    requireUser,
    paged(async (p, _req, res) => res.json({ count: await comicPageCount(p) }))
  )

  r.get(
    '/files/:id/pages/:page',
    requireUser,
    paged(async (p, req, res) => {
      const n = String(req.params.page)
      const page = /^\d{1,6}$/.test(n) ? await comicPage(p, Number(n)) : null
      if (!page) return void res.status(404).json({ error: 'No such page' })
      res.set({ 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' })
      res.type(page.mime).send(Buffer.from(page.data))
    })
  )

  // The words in one page, translated by the AI service.
  const asking = new Set<string>()
  r.post(
    '/files/:id/pages/:page/words',
    requireUser,
    json,
    wrap(async (req, res) => {
      if (!notGuest(req, res)) return
      const c = (services.ai ?? aiConfig)()
      if (!c) return void res.status(409).json({ error: 'No AI service is set up on this server' })
      const { to, rtl } = (req.body ?? {}) as { to?: unknown; rtl?: unknown }
      if (typeof to !== 'string' || !/^[a-z]{2,3}(-[A-Za-z]{2,8})?$/.test(to)) return void res.status(400).json({ error: 'Choose a language' })
      const p = await archive(req, res)
      if (!p) return
      const n = String(req.params.page)
      const page = /^\d{1,6}$/.test(n) ? await comicPage(p, Number(n)) : null
      if (!page) return void res.status(404).json({ error: 'No such page' })
      if (asking.has(me(req))) return void res.status(429).json({ error: 'Wait for the answer to your last question' })
      asking.add(me(req))
      const gone = new AbortController()
      res.on('close', () => gone.abort())
      try {
        const language = new Intl.DisplayNames(['en'], { type: 'language' }).of(to) ?? to
        res.json({ lines: await pageWords(page.data, language, rtl === true, c, completer(c), gone.signal) })
      } catch (err) {
        if (!gone.signal.aborted) throw err
      } finally {
        asking.delete(me(req))
      }
    })
  )

  r.get(
    '/holdings/:id/reading-view',
    requireUser,
    wrap(async (req, res) => {
      const id = await holding(req, res)
      if (id) res.json(await viewFor(me(req), id))
    })
  )

  r.put(
    '/holdings/:id/reading-view',
    requireUser,
    json,
    wrap(async (req, res) => {
      if (!notGuest(req, res)) return
      const id = await holding(req, res)
      if (id) res.json(await saveView(me(req), id, req.body?.scope, req.body?.view))
    })
  )

  r.delete(
    '/holdings/:id/reading-view',
    requireUser,
    wrap(async (req, res) => {
      if (!notGuest(req, res)) return
      const id = await holding(req, res)
      if (id) res.json(await resetView(me(req), id))
    })
  )

  r.get(
    '/holdings/:id/neighbours',
    requireUser,
    wrap(async (req, res) => {
      const id = await holding(req, res)
      if (!id) return
      const list = typeof req.query.list === 'string' && UUID.test(req.query.list) ? req.query.list : undefined
      const format = typeof req.query.format === 'string' ? req.query.format : undefined
      if (format && !['ebook', 'audiobook', 'comic'].includes(format)) return void res.status(400).json({ error: 'format must be ebook, audiobook or comic' })
      res.json(await neighboursFor(await requestAccess(req), id, list, format))
    })
  )

  return r
}
