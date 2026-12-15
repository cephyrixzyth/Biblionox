import express, { type NextFunction, type Request, type Response, type Router } from 'express'
import { canSeeFile, requestAccess, requireDownload } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import type { JobQueue } from '../jobs/queue.js'
import { Device, DEVICE_KINDS, Library, type DeviceKind } from '../model/index.js'
import { createDevice, deviceJson, md5, newSyncPassword, newToken, sha256 } from './devices.js'
import { HASH_FILES_JOB, hashSoon } from './jobs.js'
import { SEND_FORMATS } from './send.js'

const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response) => {
    fn(req, res).catch((err) => {
      if (!res.headersSent) res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    })
  }

function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (req.user?.get('role') !== 'admin') return void res.status(403).json({ error: 'Admins only' })
  next()
}

/** The address devices use to reach this server: PUBLIC_URL if set, else the request's own. */
export function publicBase(req: Request): string {
  const configured = process.env.PUBLIC_URL?.replace(/\/+$/, '')
  return configured || `${req.protocol}://${req.get('host')}`
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

async function cleanSettings(kind: DeviceKind, raw: unknown): Promise<Record<string, unknown>> {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const out: Record<string, unknown> = {}
  if (input.libraryIds !== undefined && kind !== 'email' && kind !== 'kosync') {
    if (!Array.isArray(input.libraryIds) || input.libraryIds.some((l) => typeof l !== 'string')) throw new Error('libraryIds must be a list of library ids')
    const found = await Library.count({ where: { id: input.libraryIds as string[] } })
    if (found !== input.libraryIds.length) throw new Error('One of those libraries does not exist')
    out.libraryIds = input.libraryIds
  }
  if (kind === 'kobo') {
    // On by default so books bought in the Kobo store keep syncing alongside the library.
    out.storeProxy = input.storeProxy !== false
    out.kepub = input.kepub !== false
  }
  if (kind === 'email') {
    if (typeof input.address !== 'string' || !EMAIL.test(input.address)) throw new Error('An email address for the device is needed')
    out.address = input.address.trim()
    const format = input.format ?? 'epub'
    if (!(SEND_FORMATS as readonly unknown[]).includes(format)) throw new Error(`format must be one of ${SEND_FORMATS.join(', ')}`)
    out.format = format
  }
  return out
}

function setup(req: Request, kind: DeviceKind, token: string, password?: string, username?: string) {
  const base = publicBase(req)
  switch (kind) {
    case 'kosync':
      return { server: `${base}/kosync`, username, password }
    case 'kobo':
      // Goes in the api_endpoint line of the Kobo's eReader.conf.
      return { apiEndpoint: `${base}/kobo/${token}` }
    case 'opds':
      return { opds12: `${base}/opds/t/${token}/v1.2/catalog`, opds2: `${base}/opds/t/${token}/v2/catalog`, basicAuth: `${base}/opds/v1.2/catalog` }
    default:
      return {}
  }
}

export interface DevicesServices {
  queue?: JobQueue
}

/** /api/v2/devices: link reader apps and e-readers, and send books to them. */
export function devicesRouter(services: DevicesServices): Router {
  const r = express.Router()
  r.use(express.json({ limit: '256kb' }))

  r.get(
    '/devices',
    requireUser,
    wrap(async (req, res) => {
      const devices = await Device.findAll({ where: { userId: req.user!.get('id') }, order: [['createdAt', 'ASC']] })
      res.json({ devices: devices.map(deviceJson) })
    })
  )

  r.post(
    '/devices',
    requireUser,
    wrap(async (req, res) => {
      const { kind, name, settings } = (req.body ?? {}) as { kind?: DeviceKind; name?: string; settings?: unknown }
      if (!kind || !(DEVICE_KINDS as readonly string[]).includes(kind)) throw new Error(`kind must be one of ${DEVICE_KINDS.join(', ')}`)
      const label = typeof name === 'string' && name.trim() ? name.trim().slice(0, 120) : kind === 'kosync' ? 'KOReader' : kind
      const created = await createDevice(req.user!.get('id') as string, kind, label, await cleanSettings(kind, settings))
      // KOReader's ids for the books, ready for its first position.
      if (kind === 'kosync' && services.queue) await hashSoon(services.queue)
      res.status(201).json({ ...deviceJson(created.device), setup: setup(req, kind, created.token, created.password, req.user!.get('username') as string) })
    })
  )

  const own = async (req: Request) => {
    const device = await Device.findOne({ where: { id: String(req.params.id), userId: req.user!.get('id') } })
    if (!device) throw Object.assign(new Error('No such device'), { status: 404 })
    return device
  }

  r.patch(
    '/devices/:id',
    requireUser,
    wrap(async (req, res) => {
      const device = await own(req).catch(() => null)
      if (!device) return void res.status(404).json({ error: 'No such device' })
      const kind = device.get('kind') as DeviceKind
      const changes: Record<string, unknown> = {}
      if (typeof req.body?.name === 'string' && req.body.name.trim()) changes.name = req.body.name.trim().slice(0, 120)
      if (req.body?.settings !== undefined) changes.settings = await cleanSettings(kind, { ...(device.get('settings') as object), ...req.body.settings })
      await device.update(changes)
      res.json(deviceJson(device))
    })
  )

  // New link or password, for when one was lost or shared by mistake. The old one stops working.
  r.post(
    '/devices/:id/reset',
    requireUser,
    wrap(async (req, res) => {
      const device = await own(req).catch(() => null)
      if (!device) return void res.status(404).json({ error: 'No such device' })
      const kind = device.get('kind') as DeviceKind
      const token = newToken()
      const password = kind === 'kosync' ? newSyncPassword() : undefined
      await device.update({ tokenHash: sha256(token), ...(password ? { secretHash: sha256(md5(password)) } : {}) })
      res.json({ ...deviceJson(device), setup: setup(req, kind, token, password, req.user!.get('username') as string) })
    })
  )

  r.delete(
    '/devices/:id',
    requireUser,
    wrap(async (req, res) => {
      const device = await own(req).catch(() => null)
      if (!device) return void res.status(404).json({ error: 'No such device' })
      await device.destroy()
      res.status(204).end()
    })
  )

  // Send a book to an email device (queued; the job does the conversion and the sending).
  r.post(
    '/devices/:id/send',
    requireUser,
    requireDownload,
    wrap(async (req, res) => {
      if (!services.queue) throw new Error('Job queue is not running')
      const device = await own(req).catch(() => null)
      if (!device) return void res.status(404).json({ error: 'No such device' })
      if (device.get('kind') !== 'email') throw new Error('Only email devices can be sent books')
      const fileId = String(req.body?.fileId ?? '')
      if (!(await canSeeFile(await requestAccess(req), fileId))) throw new Error('No such file')
      const job = await services.queue.enqueue('device.send', { deviceId: device.get('id'), fileId, userId: req.user!.get('id') })
      res.status(202).json({ jobId: job.get('id') })
    })
  )

  // Works out KOReader's ids for every book, so positions from KOReader match the library.
  r.post(
    '/devices/document-hashes',
    requireUser,
    requireAdmin,
    wrap(async (_req, res) => {
      if (!services.queue) throw new Error('Job queue is not running')
      const job = await services.queue.enqueue(HASH_FILES_JOB, {})
      res.status(202).json({ jobId: job.get('id') })
    })
  )

  return r
}
