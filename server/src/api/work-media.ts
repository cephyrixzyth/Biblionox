import express, { type Request, type Router } from 'express'
import { canSeeWork, requestAccess } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { UUID } from '../ids.js'
import { addMedia, canRecord, changeMedia, findMedia, mediaOf, mediaPath, removeMedia, type Viewer } from '../library/work-media.js'
import { wrap } from './util.js'

/** Recordings and pictures kept with a book: one's own, and those others shared. */
export function workMediaRouter(): Router {
  const r = express.Router()
  const json = express.json({ limit: '16kb' })
  const viewer = (req: Request): Viewer => ({ id: req.user!.get('id') as string, admin: req.user!.get('role') === 'admin' })
  const sees = async (req: Request, workId: string) => UUID.test(workId) && (await canSeeWork(await requestAccess(req), workId))

  r.get(
    '/works/:id/media',
    requireUser,
    wrap(async (req, res) => {
      const id = String(req.params.id)
      if (!(await sees(req, id))) return void res.status(404).json({ error: 'Not found' })
      res.json({ canAdd: req.user!.get('role') !== 'guest', canRecord: canRecord(), items: await mediaOf(id, viewer(req)) })
    })
  )
  // The file is the body; ?kind=audio or picture, and optionally title, place and shared=1.
  r.post(
    '/works/:id/media',
    requireUser,
    wrap(async (req, res) => {
      if (req.user!.get('role') === 'guest') return void res.status(403).json({ error: 'Not allowed for this account' })
      const id = String(req.params.id)
      if (!(await sees(req, id))) return void res.status(404).json({ error: 'Not found' })
      res.status(201).json(await addMedia(viewer(req), id, req, req.query))
    })
  )
  r.get(
    '/media/:id/file',
    requireUser,
    wrap(async (req, res) => {
      const m = await findMedia(viewer(req), String(req.params.id))
      if (!m || !(await sees(req, m.get('workId') as string))) return void res.status(404).json({ error: 'Not found' })
      await new Promise<void>((resolve, reject) => res.sendFile(mediaPath(m), { dotfiles: 'allow', headers: { 'Cache-Control': 'private, max-age=86400' } }, (err) => (err && !res.headersSent ? reject(err) : resolve())))
    })
  )
  r.patch(
    '/media/:id',
    json,
    requireUser,
    wrap(async (req, res) => {
      const m = await changeMedia(viewer(req), String(req.params.id), req.body ?? {})
      if (!m) return void res.status(404).json({ error: 'Not found' })
      res.json(m)
    })
  )
  r.delete(
    '/media/:id',
    requireUser,
    wrap(async (req, res) => {
      if (!(await removeMedia(viewer(req), String(req.params.id)))) return void res.status(404).json({ error: 'Not found' })
      res.status(204).end()
    })
  )
  return r
}
