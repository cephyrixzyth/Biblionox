import express, { type NextFunction, type Request, type Response, type Router } from 'express'
import { accessFor, canSeeFile, canSeeHolding } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import type { JobQueue } from '../jobs/queue.js'
import { File, Holding, Edition, NoctifluxRun } from '../model/index.js'
import { ACTIONS, fits, isAction, type ActionId } from '../noctiflux/actions.js'
import { desk, forge, loadSettings, publicSettings, saveSettings, workerFor } from '../noctiflux/config.js'
import { installFlows } from '../noctiflux/flows.js'
import { readTranscript, transcriptPath } from '../noctiflux/forge.js'
import { existsSync } from 'node:fs'
import { cancelRun, filesForAction, runJson, runsFor, savedBytes, startRun } from '../noctiflux/runs.js'
import { wrap } from './util.js'
import type { Sequelize } from 'sequelize'
import { UUID } from '../ids.js'


function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (req.user?.get('role') !== 'admin') return void res.status(403).json({ error: 'Admins only' })
  if (req.user.get('kidsMode')) return void res.status(403).json({ error: 'Turn off kids mode first' })
  next()
}

/** Members can change books (as with the audio tools); guests and read-only accounts can't. */
function requireMember(req: Request, res: Response, next: NextFunction) {
  if (!['admin', 'user'].includes(String(req.user?.get('role')))) return void res.status(403).json({ error: 'Your account can only read' })
  next()
}

const notFound = (message: string) => Object.assign(new Error(message), { status: 404 })

/**
 * Work on files (/api/v2/noctiflux/...): converting, shrinking and unpacking, by Biblionox itself or
 * by Noctiflux. Settings and flow set-up for admins, starting work on a book's file, following it,
 * and transcripts.
 */
export function noctifluxRouter(options: { sequelize: Sequelize; queue?: JobQueue }): Router {
  const r = express.Router()
  r.use('/noctiflux', express.json({ limit: '256kb' }))
  const admin = [requireUser, requireAdmin]
  const member = [requireUser, requireMember]
  const queue = () => {
    if (!options.queue) throw Object.assign(new Error('The job queue is not running'), { status: 503 })
    return options.queue
  }

  r.get(
    '/noctiflux/settings',
    ...admin,
    wrap(async (_req, res) => {
      res.json({ settings: publicSettings(await loadSettings()), actions: Object.values(ACTIONS) })
    })
  )

  r.put(
    '/noctiflux/settings',
    ...admin,
    wrap(async (req, res) => {
      res.json({ settings: publicSettings(await saveSettings((req.body ?? {}) as Record<string, unknown>)) })
    })
  )

  // Checks the address and token (and Forge, when set) and lists the flows to pick from.
  r.post(
    '/noctiflux/test',
    ...admin,
    wrap(async (_req, res) => {
      const s = await loadSettings()
      const out: { desk: string | null; forge: string | null; flows: number } = { desk: null, forge: null, flows: 0 }
      if (s.url) {
        const client = desk(s)
        await client.status()
        out.flows = (await client.flows()).length
        out.desk = 'ok'
      }
      if (s.forgeUrl) {
        await forge(s).health()
        out.forge = 'ok'
      }
      if (!out.desk && !out.forge) throw new Error('Set the Noctiflux address first')
      res.json(out)
    })
  )

  r.get(
    '/noctiflux/flows',
    ...admin,
    wrap(async (_req, res) => {
      const flows = await desk(await loadSettings()).flows()
      // File flows only (type 0): failure flows and subflows can't take a file.
      res.json({ flows: flows.filter((f) => f.type === 0).sort((a, b) => a.name.localeCompare(b.name)) })
    })
  )

  r.post(
    '/noctiflux/install-flows',
    ...admin,
    wrap(async (req, res) => {
      const s = await loadSettings()
      const report = await installFlows(desk(s), s, { rebuild: req.body?.rebuild === true })
      res.json({ report, settings: publicSettings(await loadSettings()) })
    })
  )

  // What can be done to a copy of a book: each fitting action, per file.
  r.get(
    '/noctiflux/holdings/:id',
    requireUser,
    wrap(async (req, res) => {
      const id = String(req.params.id)
      if (!UUID.test(id) || !(await canSeeHolding(await accessFor(req.user!), id))) throw notFound('Copy not found')
      const s = await loadSettings()
      const holding = await Holding.findByPk(id, { include: [{ model: File, as: 'files' }, { model: Edition, as: 'edition' }] })
      if (!holding) throw notFound('Copy not found')
      const format = (holding.get('edition') as Edition).get('format') as string
      // Databases give rows in any order they like.
      const place = (f: File) => (f.get('trackIndex') as number | null) ?? Infinity
      const inOrder = [...((holding.get('files') as File[]) ?? [])].sort((x, y) => (place(x) === place(y) ? (x.get('path') as string).localeCompare(y.get('path') as string) : place(x) - place(y)))
      const files = inOrder.map((f) => {
        const p = f.get('path') as string
        const actions = Object.values(ACTIONS)
          .filter((a) => !a.inboxOnly && a.id !== 'custom' && fits(a, p, format))
          .filter((a) => workerFor(s, a.id, p))
          .map((a) => a.id)
        return { id: f.get('id') as string, name: p.split(/[\\/]/).pop()!, actions, transcript: existsSync(transcriptPath(f.get('id') as string)) }
      })
      // A Forge task covers the whole audiobook, so it is offered once, on the first audio file.
      const seen = new Set<string>()
      for (const f of files) {
        f.actions = f.actions.filter((a) => ACTIONS[a].kind !== 'forge' || (!seen.has(a) && (seen.add(a), true)))
      }
      res.json({ custom: s.enabled && s.transport === 'shared', files, runs: (await runsFor({ holdingId: id }, 10)).map(runJson) })
    })
  )

  r.post(
    '/noctiflux/runs',
    ...member,
    wrap(async (req, res) => {
      const body = (req.body ?? {}) as { action?: unknown; fileId?: unknown; flowUid?: unknown }
      if (!isAction(body.action)) throw new Error('Choose what to do with the file')
      const fileId = String(body.fileId ?? '')
      if (!UUID.test(fileId) || !(await canSeeFile(await accessFor(req.user!), fileId))) throw notFound('File not found')
      if (body.action === 'custom' && req.user!.get('role') !== 'admin') throw Object.assign(new Error('Only admins can run any flow'), { status: 403 })
      const flowUid = typeof body.flowUid === 'string' && UUID.test(body.flowUid) ? body.flowUid : undefined
      const run = await startRun(queue(), { action: body.action, fileId, flowUid, requestedBy: req.user!.get('id') as string })
      res.status(202).json({ run: runJson(run) })
    })
  )

  // Bulk: every fitting file in a library, or in the books picked.
  r.post(
    '/noctiflux/bulk',
    ...admin,
    wrap(async (req, res) => {
      const body = (req.body ?? {}) as { action?: unknown; libraryId?: unknown; workIds?: unknown; limit?: unknown }
      if (!isAction(body.action) || ACTIONS[body.action].inboxOnly || body.action === 'custom') throw new Error('Choose an action that works on library books')
      const libraryId = typeof body.libraryId === 'string' && UUID.test(body.libraryId) ? body.libraryId : undefined
      const workIds = Array.isArray(body.workIds) ? body.workIds.filter((w): w is string => typeof w === 'string' && UUID.test(w)).slice(0, 1000) : undefined
      if (!libraryId && !workIds?.length) throw new Error('Choose a library or some books')
      const limit = Math.min(Math.max(Number(body.limit) || 200, 1), 1000)
      const files = await filesForAction(body.action as ActionId, { libraryId, workIds }, limit)
      let started = 0
      const skipped: string[] = []
      for (const fileId of files) {
        try {
          await startRun(queue(), { action: body.action as ActionId, fileId, requestedBy: req.user!.get('id') as string })
          started++
        } catch (err) {
          if (skipped.length < 20) skipped.push((err as Error).message)
        }
      }
      res.status(202).json({ matched: files.length, started, skipped })
    })
  )

  r.get(
    '/noctiflux/runs',
    ...admin,
    wrap(async (req, res) => {
      const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500)
      res.json({ runs: (await runsFor({}, limit)).map(runJson), saved: await savedBytes() })
    })
  )

  r.get(
    '/noctiflux/runs/:id',
    requireUser,
    wrap(async (req, res) => {
      const id = String(req.params.id)
      const run = UUID.test(id) ? await NoctifluxRun.findByPk(id) : null
      if (!run) throw notFound('Run not found')
      const holdingId = run.get('holdingId') as string | null
      const mine = run.get('requestedBy') === req.user!.get('id')
      if (req.user!.get('role') !== 'admin' && !(mine && holdingId && (await canSeeHolding(await accessFor(req.user!), holdingId)))) throw notFound('Run not found')
      res.json({ run: runJson(run) })
    })
  )

  r.post(
    '/noctiflux/runs/:id/cancel',
    ...member,
    wrap(async (req, res) => {
      const id = String(req.params.id)
      const run = UUID.test(id) ? await NoctifluxRun.findByPk(id) : null
      if (!run) throw notFound('Run not found')
      if (req.user!.get('role') !== 'admin' && run.get('requestedBy') !== req.user!.get('id')) throw Object.assign(new Error('Only the person who started it, or an admin, can stop it'), { status: 403 })
      res.json({ run: runJson(await cancelRun(queue(), id)) })
    })
  )

  // The transcript Forge made of an audio file, as SRT.
  r.get(
    '/noctiflux/transcripts/:fileId',
    requireUser,
    wrap(async (req, res) => {
      const id = String(req.params.fileId)
      if (!UUID.test(id) || !(await canSeeFile(await accessFor(req.user!), id))) throw notFound('File not found')
      const text = await readTranscript(id)
      if (text == null) throw notFound('No transcript yet')
      const file = await File.findByPk(id)
      const name = String(file?.get('path') ?? 'transcript').split(/[\\/]/).pop()!.replace(/\.[^.]+$/, '')
      res.setHeader('Content-Type', 'application/x-subrip; charset=utf-8')
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}.srt`)
      res.send(text)
    })
  )

  return r
}
