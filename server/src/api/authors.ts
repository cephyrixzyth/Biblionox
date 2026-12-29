import express, { type Router } from 'express'
import { requireUser } from '../auth/index.js'
import { UUID } from '../ids.js'
import { AUTHORS_JOB } from '../housekeeping/jobs.js'
import { authorPicture, forgetAuthor, lookUpAuthor } from '../library/author-profile.js'
import { Contributor, Job } from '../model/index.js'
import { adminOnly, wrap } from './util.js'
import type { V2Services } from './v2.js'

/** Who an author is: their picture, life and prizes. */
export function authorsRouter(services: V2Services): Router {
  const r = express.Router()
  const known = async (id: string) => UUID.test(id) && !!(await Contributor.count({ where: { id } }))

  r.post(
    '/authors/look-up',
    requireUser,
    adminOnly,
    wrap(async (_req, res) => {
      if (!services.queue) throw new Error('Job queue is not running')
      // One at a time: asked for again, it is the one already going.
      const going = await Job.findOne({ where: { type: AUTHORS_JOB, status: ['queued', 'running'] } })
      res.status(202).json({ jobId: (going ?? (await services.queue.enqueue(AUTHORS_JOB))).get('id') })
    })
  )

  r.post(
    '/authors/:id/profile',
    requireUser,
    adminOnly,
    wrap(async (req, res) => {
      const id = String(req.params.id)
      if (!(await known(id))) return void res.status(404).json({ error: 'Not found' })
      res.json({ profile: await lookUpAuthor(id) })
    })
  )

  r.delete(
    '/authors/:id/profile',
    requireUser,
    adminOnly,
    wrap(async (req, res) => {
      const id = String(req.params.id)
      if (!(await known(id))) return void res.status(404).json({ error: 'Not found' })
      await forgetAuthor(id)
      res.status(204).end()
    })
  )

  r.get(
    '/authors/:id/picture',
    requireUser,
    wrap(async (req, res) => {
      const id = String(req.params.id)
      const picture = UUID.test(id) ? await authorPicture(id) : null
      if (!picture) return void res.status(404).json({ error: 'Not found' })
      res.type(picture.type)
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.sendFile(picture.path, { dotfiles: 'allow', headers: { 'Cache-Control': 'private, max-age=86400' } })
    })
  )
  return r
}
