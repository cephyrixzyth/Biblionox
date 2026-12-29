import { existsSync } from 'node:fs'
import path from 'node:path'
import express, { type Request, type Router } from 'express'
import { canSeeFile, requestAccess } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { converted, targetsFor, type Target } from '../convert/index.js'
import { CONVERT_JOB, refuseSecond } from '../convert/save.js'
import { mayUpload } from '../housekeeping/uploads.js'
import { UUID } from '../ids.js'
import type { JobQueue } from '../jobs/queue.js'
import { mimeOf } from '../library/media-types.js'
import { Edition, File, Holding, Job } from '../model/index.js'
import { wrap } from './util.js'

const refuse = (status: number, message: string) => Object.assign(new Error(message), { status })

/** Ebooks in another format: downloaded, or kept in the library as one more copy. */
export function convertRouter(options: { queue?: JobQueue }): Router {
  const r = express.Router()

  const asked = async (req: Request) => {
    const id = String(req.params.id)
    const file = UUID.test(id) && (await canSeeFile(await requestAccess(req), id)) ? await File.findByPk(id) : null
    if (!file) throw refuse(404, 'Not found')
    const p = file.get('path') as string
    const to = String(req.params.format) as Target
    if (!targetsFor(p).includes(to)) throw refuse(400, "This file can't be turned into that format")
    if (!existsSync(p)) throw refuse(404, 'The file is missing from the library folder')
    return { file, path: p, to }
  }

  r.get(
    '/files/:id/as/:format',
    requireUser,
    wrap(async (req, res) => {
      if (!(await requestAccess(req)).canDownload) return void res.status(403).json({ error: 'Downloads are turned off for this account' })
      const { path: p, to } = await asked(req)
      let made: string
      try {
        made = await converted(p, to)
      } catch (e) {
        return void res.status(422).json({ error: (e as Error).message })
      }
      res.attachment(`${path.basename(p).replace(/(\.kepub)?\.[^.]+$/i, '')}.${to === 'kepub' ? 'kepub.epub' : to}`)
      const type = mimeOf(made)
      if (type) res.type(type)
      // The path is one the server made in its cache folder, which may sit under a dot folder.
      res.sendFile(made, { dotfiles: 'allow', headers: { 'Cache-Control': 'private, max-age=3600' } })
    })
  )

  // Converting takes a while, so it is a job; the answer says which.
  r.post(
    '/files/:id/as/:format',
    requireUser,
    wrap(async (req, res) => {
      if (!(await mayUpload(req.user!))) return void res.status(403).json({ error: 'Not allowed for this account' })
      if (!options.queue) return void res.status(503).json({ error: 'The job queue is not running' })
      const { file, to } = await asked(req)
      const holding = await Holding.findByPk(file.get('holdingId') as string, { include: [{ model: Edition, as: 'edition' }] })
      await refuseSecond((holding?.get('edition') as Edition).get('workId') as string, to)
      const job = await options.queue.enqueue(CONVERT_JOB, { fileId: file.get('id'), to, userId: req.user!.get('id') })
      res.status(202).json({ jobId: job.get('id') })
    })
  )
  r.get(
    '/files/conversions/:id',
    requireUser,
    wrap(async (req, res) => {
      const job = UUID.test(String(req.params.id)) ? await Job.findByPk(String(req.params.id)) : null
      if (!job || job.get('type') !== CONVERT_JOB || (job.get('payload') as { userId?: string }).userId !== req.user!.get('id')) return void res.status(404).json({ error: 'Not found' })
      res.json({ status: job.get('status'), error: job.get('error') ?? null, holdingId: ((job.get('state') ?? {}) as { holdingId?: string }).holdingId ?? null })
    })
  )
  return r
}
