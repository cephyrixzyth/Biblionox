import express, { type Request, type Response, type Router } from 'express'
import { PERMISSIONS, type Permission } from '@biblionox/sdk'
import { Op } from 'sequelize'
import { hashPassword, issueToken, requireUser } from '../auth/index.js'
import { adminOnly as adminGuard, errorAnswer } from './util.js'
import type { JobQueue } from '../jobs/queue.js'
import { Job, PluginRecord, Setting, User } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import type { AlignerClient } from '../readalong/client.js'
import type { DictionaryShelf } from '../reading/dictionary.js'

export interface V2Services {
  queue?: JobQueue
  plugins?: PluginHost
  /** The read-along alignment service, when ALIGNER_URL is set. */
  aligner?: AlignerClient | null
  /** Word lookup; read from DICT_DIR when not given. */
  dictionaries?: DictionaryShelf
}

const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response) => {
    fn(req, res).catch((err) => {
      const answer = errorAnswer(err)
      if (answer.internal) console.error(`${req.method} ${req.path} failed`, err)
      if (!res.headersSent) res.status(answer.status).json({ error: answer.message })
    })
  }


const jobJson = (j: Job) => ({
  id: j.get('id'),
  type: j.get('type'),
  status: j.get('status'),
  stage: j.get('stage'),
  progress: j.get('progress'),
  attempts: j.get('attempts'),
  maxAttempts: j.get('maxAttempts'),
  error: j.get('error'),
  createdAt: j.get('createdAt'),
  finishedAt: j.get('finishedAt')
})

/** The new API. Admin routes manage jobs and plugins. */
export function v2Router(services: V2Services): Router {
  const r = express.Router()
  r.use(express.json({ limit: '1mb' }))

  // First run: the web app asks whether to show the setup screen.
  r.get(
    '/setup',
    wrap(async (_req, res) => {
      res.json({ needed: (await User.count()) === 0 })
    })
  )

  // First run: creates the first admin. Closed as soon as any user exists.
  r.post(
    '/setup',
    wrap(async (req, res) => {
      if ((await User.count()) > 0) return void res.status(409).json({ error: 'Already set up' })
      const { username, password } = (req.body ?? {}) as { username?: string; password?: string }
      if (!username || !password || password.length < 8) throw new Error('A username and a password of at least 8 characters are needed')
      const passwordHash = await hashPassword(password)
      // The setting's key can only be written once, so of two first-run requests at the same
      // moment only one gets past here and makes an admin.
      try {
        await Setting.create({ key: 'setupDone', value: new Date().toISOString() })
      } catch {
        return void res.status(409).json({ error: 'Already set up' })
      }
      let user: User
      try {
        user = await User.create({ username, passwordHash, role: 'admin' })
      } catch (err) {
        await Setting.destroy({ where: { key: 'setupDone' } })
        throw err
      }
      res.status(201).json({ id: user.get('id'), token: await issueToken(user.get('id') as string, { method: 'setup', req }) })
    })
  )

  // Admin routes carry their own guard, so other /api/v2 routes stay open to every signed-in user.
  const adminOnly = [requireUser, adminGuard]

  r.get(
    '/jobs',
    ...adminOnly,
    wrap(async (req, res) => {
      const status = typeof req.query.status === 'string' ? req.query.status.split(',') : undefined
      const jobs = await Job.findAll({ where: status ? { status: { [Op.in]: status } } : {}, order: [['createdAt', 'DESC']], limit: 200 })
      res.json({ jobs: jobs.map(jobJson) })
    })
  )

  for (const action of ['pause', 'resume', 'cancel', 'retry'] as const) {
    r.post(
      `/jobs/:id/${action}`,
      ...adminOnly,
      wrap(async (req, res) => {
        if (!services.queue) throw new Error('Job queue is not running')
        const ok = await services.queue[action](String(req.params.id))
        if (!ok) return void res.status(409).json({ error: `This job can't ${action} from its current status` })
        res.json(jobJson((await Job.findByPk(String(req.params.id)))!))
      })
    )
  }

  r.get(
    '/plugins',
    ...adminOnly,
    wrap(async (_req, res) => {
      const recs = await PluginRecord.findAll({ order: [['id', 'ASC']] })
      res.json({
        plugins: recs.map((p) => ({
          id: p.get('id'),
          version: p.get('version'),
          origin: p.get('origin'),
          enabled: p.get('enabled'),
          manifest: p.get('manifest'),
          grantedPermissions: p.get('grantedPermissions')
        }))
      })
    })
  )

  r.post(
    '/plugins/install',
    ...adminOnly,
    wrap(async (req, res) => {
      if (!services.plugins) throw new Error('Plugins are not available')
      const { url, sha256 } = (req.body ?? {}) as { url?: string; sha256?: string }
      if (!url || !/^https?:\/\//.test(url)) throw new Error('A manifest URL is needed')
      res.status(201).json(await services.plugins.installFromUrl(url, sha256))
    })
  )

  r.post(
    '/plugins/:id/enable',
    ...adminOnly,
    wrap(async (req, res) => {
      if (!services.plugins) throw new Error('Plugins are not available')
      const permissions = ((req.body?.permissions as string[]) ?? []).filter((p): p is Permission => (PERMISSIONS as readonly string[]).includes(p))
      await services.plugins.enable(String(req.params.id), permissions)
      res.json({ enabled: true })
    })
  )

  r.post(
    '/plugins/:id/disable',
    ...adminOnly,
    wrap(async (req, res) => {
      if (!services.plugins) throw new Error('Plugins are not available')
      await services.plugins.disable(String(req.params.id))
      res.json({ enabled: false })
    })
  )

  r.put(
    '/plugins/:id/scopes/:scope',
    ...adminOnly,
    wrap(async (req, res) => {
      if (!services.plugins) throw new Error('Plugins are not available')
      const scope = String(req.params.scope)
      if (!/^(global|library:[\w-]+|user:[\w-]+)$/.test(scope)) throw new Error('Scope must be global, library:<id> or user:<id>')
      await services.plugins.setScope(String(req.params.id), scope, req.body?.enabled !== false, req.body?.settings ?? {})
      res.json({ scope, enabled: req.body?.enabled !== false })
    })
  )

  r.post(
    '/works/:id/match',
    ...adminOnly,
    wrap(async (req, res) => {
      if (!services.queue) throw new Error('Job queue is not running')
      const job = await services.queue.enqueue('metadata.match-work', { workId: String(req.params.id) })
      res.status(202).json(jobJson(job))
    })
  )

  return r
}
