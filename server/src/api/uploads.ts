import express, { type NextFunction, type Request, type Response, type Router } from 'express'
import { record } from '../activity/log.js'
import { requireUser } from '../auth/index.js'
import { INBOX_SCAN_JOB, inboxFolder } from '../housekeeping/inbox.js'
import { acceptedTypes, addPart, cancelUpload, finishUploads, mayUpload, PART_LIMIT, PART_SIZE, saveUploadSettings, startUpload, unfinishedUploads, uploadSettings } from '../housekeeping/uploads.js'
import type { JobQueue } from '../jobs/queue.js'
import { Job } from '../model/index.js'
import { adminOnly, wrap } from './util.js'

/** Adding books from the browser, in parts, into the inbox for review. */
export function uploadsRouter(services: { queue?: JobQueue }): Router {
  const r = express.Router()
  const json = express.json({ limit: '256kb' })
  const uploader = async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!(await mayUpload(req.user!))) return void res.status(403).json({ error: 'Not allowed for this account' })
      next()
    } catch (err) {
      next(err)
    }
  }
  const guard = [requireUser, uploader]
  const me = (req: Request) => req.user!.get('id') as string

  // Asked by everyone, to know whether to offer it.
  r.get(
    '/uploads',
    requireUser,
    wrap(async (req, res) => {
      if (!(await mayUpload(req.user!))) return void res.json({ allowed: false })
      const ready = !!(await inboxFolder())
      res.json({ allowed: true, ready, maxSize: (await uploadSettings()).maxSizeMb * 1024 ** 2, partSize: PART_SIZE, types: acceptedTypes(), unfinished: ready ? await unfinishedUploads(me(req)) : [] })
    })
  )
  r.post(
    '/uploads',
    ...guard,
    json,
    wrap(async (req, res) => {
      res.json(await startUpload(me(req), req.body ?? {}))
    })
  )
  r.put(
    '/uploads/:id',
    ...guard,
    express.raw({ type: () => true, limit: PART_LIMIT }),
    wrap(async (req, res) => {
      const offset = Number(req.query.offset)
      if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Say where this part starts')
      if (!Buffer.isBuffer(req.body) || !req.body.length) throw new Error('This part is empty')
      const { ok, received } = await addPart(me(req), String(req.params.id), offset, req.body)
      res.status(ok ? 200 : 409).json(ok ? { received } : { error: 'This part does not follow the last one', received })
    })
  )
  r.post(
    '/uploads/finish',
    ...guard,
    json,
    wrap(async (req, res) => {
      const { added } = await finishUploads(me(req), Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [])
      if (added.length) {
        await record('Added files to the inbox', { userId: me(req), username: req.user!.get('username') as string, summary: added.join(', ').slice(0, 250) })
        // One waiting scan picks up everything that came in before it starts.
        if (services.queue && !(await Job.count({ where: { type: INBOX_SCAN_JOB, status: 'queued' } }))) await services.queue.enqueue(INBOX_SCAN_JOB, {})
      }
      res.json({ added })
    })
  )
  r.delete(
    '/uploads/:id',
    ...guard,
    wrap(async (req, res) => {
      await cancelUpload(me(req), String(req.params.id))
      res.status(204).end()
    })
  )

  r.get('/admin/uploads', requireUser, adminOnly, wrap(async (_req, res) => res.json(await uploadSettings())))
  r.put('/admin/uploads', requireUser, adminOnly, json, wrap(async (req, res) => res.json(await saveUploadSettings(req.body ?? {}))))
  return r
}
