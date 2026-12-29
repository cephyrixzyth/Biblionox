import path from 'node:path'
import express, { type Request, type Router } from 'express'
import { requireUser } from '../auth/index.js'
import { UUID } from '../ids.js'
import type { JobQueue } from '../jobs/queue.js'
import { Job, RemoteFolder } from '../model/index.js'
import { dataDir } from '../noctiflux/config.js'
import { isCloud, startCloudSignIn } from '../remote/cloud.js'
import { cloudTicket, REMOTE_JOB, remoteJson, removeRemote, saveRemote } from '../remote/service.js'
import { adminOnly, wrap } from './util.js'

/** Folders on another computer whose books are copied into a library. Admins only. */
export function remoteRouter(options: { queue?: JobQueue }): Router {
  const r = express.Router()
  const json = express.json({ limit: '100kb' })
  const admin = [requireUser, adminOnly]
  const find = async (req: Request) => {
    const row = UUID.test(String(req.params.id)) ? await RemoteFolder.findByPk(String(req.params.id)) : null
    if (!row) throw Object.assign(new Error('Not found'), { status: 404 })
    return row
  }
  /** Queues a copy of one folder, or gives back the one that is waiting or running already. */
  const copy = async (id: string) => {
    if (!options.queue) return null
    const busy = (await Job.findAll({ attributes: ['id', 'payload'], where: { type: REMOTE_JOB, status: ['queued', 'running'] } })).find((j) => (j.get('payload') as { remoteId?: string }).remoteId === id)
    return (busy ?? (await options.queue.enqueue(REMOTE_JOB, { remoteId: id }))).get('id') as string
  }

  r.get(
    '/admin/remote-folders',
    ...admin,
    wrap(async (_req, res) => {
      const [rows, jobs] = await Promise.all([RemoteFolder.findAll({ order: [['createdAt', 'ASC']] }), Job.findAll({ attributes: ['payload', 'progress', 'status'], where: { type: REMOTE_JOB, status: ['queued', 'running'] } })])
      const running = new Map(jobs.map((j) => [(j.get('payload') as { remoteId?: string }).remoteId, j]))
      res.json({ keptIn: path.join(dataDir(), 'remote'), folders: rows.map((x) => ({ ...remoteJson(x), copying: running.has(x.get('id') as string) ? Number(running.get(x.get('id') as string)!.get('progress') ?? 0) : null })) })
    })
  )
  r.post(
    '/admin/remote-folders',
    json,
    ...admin,
    wrap(async (req, res) => {
      const row = await saveRemote((req.body ?? {}) as Record<string, unknown>)
      const jobId = row.get('enabled') ? await copy(row.get('id') as string) : null
      res.status(201).json({ ...remoteJson(row), jobId })
    })
  )
  // Signing in to a cloud: where to do that, then with the code it gives, a sign-in to save the folder with.
  r.post(
    '/admin/remote-folders/sign-in',
    json,
    ...admin,
    wrap(async (req, res) => {
      const { kind, code, ...rest } = (req.body ?? {}) as Record<string, unknown>
      if (!isCloud(kind)) return void res.status(400).json({ error: 'Choose how it is reached' })
      if (code) return void res.json({ ticket: await cloudTicket(kind, { ...rest, code }) })
      res.json(await startCloudSignIn(kind, String(rest.username ?? '').trim().slice(0, 200)))
    })
  )
  r.patch(
    '/admin/remote-folders/:id',
    json,
    ...admin,
    wrap(async (req, res) => res.json(remoteJson(await saveRemote((req.body ?? {}) as Record<string, unknown>, await find(req)))))
  )
  r.post(
    '/admin/remote-folders/:id/copy',
    ...admin,
    wrap(async (req, res) => {
      const jobId = await copy((await find(req)).get('id') as string)
      if (!jobId) return void res.status(503).json({ error: 'The job queue is not running' })
      res.status(202).json({ jobId })
    })
  )
  r.delete(
    '/admin/remote-folders/:id',
    ...admin,
    wrap(async (req, res) => {
      await removeRemote(await find(req))
      res.status(204).end()
    })
  )
  return r
}
