import express, { type Request, type Router } from 'express'
import { canSeeFile, requestAccess } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { UUID } from '../ids.js'
import { BookGuide, BookTextFile } from '../model/index.js'
import { aiConfig } from '../reading/ai.js'
import { ensureGuide, guideView, writeUpTo, type Place } from '../reading/guide.js'
import { adminOnly, wrap } from './util.js'
import type { V2Services } from './v2.js'

const num = (v: unknown) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN
  return Number.isFinite(n) ? n : null
}

function placeOf(source: Record<string, unknown>): Place {
  const href = typeof source.href === 'string' && source.href.length <= 1000 ? source.href : null
  return { href, within: num(source.within), fraction: num(source.fraction) }
}

/**
 * The story so far and the guide to a book's characters and terms, for one ebook file, as far
 * as the reader's place and no further. Off unless the server owner set up an AI service.
 */
export function guideRouter(services: V2Services): Router {
  const r = express.Router()
  const config = services.ai ?? aiConfig

  /** The read text of a file this person may open, or null with the reason it has none. */
  async function textOf(req: Request) {
    const fileId = String(req.params.id)
    if (!UUID.test(fileId) || !(await canSeeFile(await requestAccess(req), fileId))) return { status: 404 as const }
    const text = await BookTextFile.findOne({ where: { fileId } })
    return { status: 200 as const, text: text?.get('status') === 'done' && (text.get('passages') as number) > 0 ? text : null }
  }

  r.get(
    '/files/:id/guide',
    requireUser,
    wrap(async (req, res) => {
      const found = await textOf(req)
      if (found.status === 404) return void res.status(404).json({ error: 'No such file' })
      const c = config()
      if (!c) return void res.json({ configured: false, available: false })
      if (!found.text) return void res.json({ configured: true, available: false })
      // Looking never starts anything: a guide that hasn't been asked for stays unwritten.
      const guide = await BookGuide.findOne({ where: { textFileId: found.text.get('id') } })
      const stale = guide && new Date(guide.get('textIndexedAt') as Date).getTime() !== new Date(found.text.get('indexedAt') as Date).getTime()
      res.json({ configured: true, available: true, ...(await guideView(stale ? null : guide, placeOf(req.query as Record<string, unknown>))) })
    })
  )

  r.post(
    '/files/:id/guide',
    express.json({ limit: '10kb' }),
    requireUser,
    wrap(async (req, res) => {
      if (req.user!.get('role') === 'guest') return void res.status(403).json({ error: 'Not allowed for this account' })
      const found = await textOf(req)
      if (found.status === 404) return void res.status(404).json({ error: 'No such file' })
      const c = config()
      if (!c || !services.queue) return void res.status(409).json({ error: 'No AI service is set up on this server' })
      if (!found.text) return void res.status(409).json({ error: "This book's text has not been read yet" })
      const place = placeOf((req.body ?? {}) as Record<string, unknown>)
      const guide = await ensureGuide(BookGuide.sequelize!, found.text, c)
      await writeUpTo(services.queue, guide, place)
      res.status(202).json({ configured: true, available: true, ...(await guideView(await guide.reload(), place)) })
    })
  )

  // Throws a book's guide away, so it is written afresh (after changing the model, say).
  r.delete(
    '/files/:id/guide',
    requireUser,
    adminOnly,
    wrap(async (req, res) => {
      const found = await textOf(req)
      if (found.status === 404) return void res.status(404).json({ error: 'No such file' })
      const guide = found.text ? await BookGuide.findOne({ where: { textFileId: found.text.get('id') } }) : null
      if (guide?.get('jobId')) await services.queue?.cancel(guide.get('jobId') as string).catch(() => undefined)
      await guide?.destroy()
      res.status(204).end()
    })
  )

  return r
}
