import express, { type NextFunction, type Request, type Response, type Router } from 'express'
import { UniqueConstraintError } from 'sequelize'
import { accessFor, canSeeHolding } from '../auth/access.js'
import { Device, KosyncProgress, User } from '../model/index.js'
import { latestProgress, recordProgress } from '../library/progress.js'
import type { JobQueue } from '../jobs/queue.js'
import { fileForDocument } from './document-hash.js'
import { placeForKoreader, placeFromKoreader } from './place/index.js'
import { hashForUnknown } from './jobs.js'
import { safeEqual, sha256, touch } from './devices.js'

/**
 * The KOReader progress sync protocol, mounted at /kosync. In KOReader, set a custom sync
 * server of https://<host>/kosync and sign in with your Biblionox user name and the sync
 * password from Settings > Devices. Self-registration is off: accounts come from Biblionox.
 */

const ERRORS = {
  unauthorized: [401, 2001, 'Unauthorized'],
  invalid: [403, 2003, 'Invalid request'],
  document: [403, 2004, "Field 'document' not provided."],
  registrationOff: [402, 2005, 'User registration is disabled.'],
  unservable: [403, 2007, "Field 'document' contains characters the read route cannot serve."],
  badJson: [400, 103, 'Could not parse JSON in body.'],
  notObject: [400, 104, 'Body should be a JSON hash.'],
  server: [502, 2000, 'Unknown server error.']
} as const

function fail(res: Response, which: keyof typeof ERRORS) {
  const [status, code, message] = ERRORS[which]
  res.status(status).json({ message, code })
}

const validKeyField = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && !v.includes(':')

declare module 'express-serve-static-core' {
  interface Request {
    kosyncUser?: User
  }
}

export async function authenticate(req: Request, res: Response, next: NextFunction) {
  const username = req.header('x-auth-user')
  const key = req.header('x-auth-key')
  if (!validKeyField(username) || !key) return fail(res, 'unauthorized')
  const user = await User.findOne({ where: { username } })
  if (!user || user.get('disabled')) return fail(res, 'unauthorized')
  const hash = sha256(key)
  const devices = await Device.findAll({ where: { userId: user.get('id'), kind: 'kosync' } })
  const device = devices.find((d) => safeEqual((d.get('secretHash') as string) ?? '', hash))
  if (!device) return fail(res, 'unauthorized')
  await touch(device)
  req.kosyncUser = user
  next()
}

const wrap =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => {
    fn(req, res, next).catch((err) => {
      console.error('kosync error', err)
      if (!res.headersSent) fail(res, 'server')
    })
  }

/** Document ids are stored up to 255 characters and must fit in one URL path segment. */
const servable = (doc: string) => doc.length <= 255 && !doc.includes('/') && doc !== '.' && doc !== '..'

function progressJson(row: KosyncProgress) {
  const out: Record<string, unknown> = {
    document: row.get('document'),
    percentage: row.get('percentage'),
    progress: row.get('progress'),
    device: row.get('device'),
    timestamp: Number(row.get('timestamp'))
  }
  const deviceId = row.get('deviceId')
  if (deviceId != null) out.device_id = deviceId
  return out
}

/**
 * The place to offer KOReader when the book was last read in another reader (the web app, a
 * phone), in KOReader's own form. Null when KOReader was the last to save, or when the other
 * reader's place can't be matched to this file; KOReader then gets what it last saved itself.
 */
async function readElsewhere(user: User, document: string, row: KosyncProgress | null) {
  const file = await fileForDocument(document)
  if (!file || (row?.get('holdingId') && row.get('holdingId') !== file.holdingId)) return null
  if (!(await canSeeHolding(await accessFor(user), file.holdingId))) return null
  const latest = await latestProgress(user.get('id') as string, file.holdingId)
  if (!latest || latest.get('id') === row?.get('eventId')) return null
  const at = (latest.get('at') as Date).getTime()
  if (row && at <= Number(row.get('timestamp')) * 1000) return null
  const progress = await placeForKoreader(file.path, latest.get('locator') as string | null)
  if (!progress) return null
  return {
    document,
    percentage: latest.get('fraction'),
    progress,
    device: (latest.get('device') as string | null) || 'Biblionox',
    // Never a KOReader device's own id, so KOReader treats this as coming from somewhere else.
    device_id: 'biblionox',
    timestamp: Math.floor(at / 1000)
  }
}

export function kosyncRouter(services: { queue?: JobQueue } = {}): Router {
  const r = express.Router()

  // The client sends JSON, sometimes without a Content-Type, so every body is read as JSON.
  r.use(express.text({ type: () => true, limit: '256kb' }))
  r.use((req, res, next) => {
    const raw = typeof req.body === 'string' ? req.body : ''
    if (!raw.trim()) {
      req.body = {}
      return next()
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return fail(res, 'badJson')
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return fail(res, 'notObject')
    req.body = parsed
    next()
  })

  r.get('/healthcheck', (_req, res) => void res.json({ state: 'OK' }))

  r.post('/users/create', (_req, res) => fail(res, 'registrationOff'))

  r.get('/users/auth', wrap(authenticate), (_req, res) => void res.json({ authorized: 'OK' }))

  r.put(
    '/syncs/progress',
    wrap(authenticate),
    wrap(async (req, res) => {
      const body = req.body as Record<string, unknown>
      const { document, progress, device } = body
      if (!validKeyField(document)) return fail(res, 'document')
      if (!servable(document)) return fail(res, 'unservable')
      const percentage = typeof body.percentage === 'number' ? body.percentage : typeof body.percentage === 'string' && body.percentage.trim() !== '' ? Number(body.percentage) : NaN
      if (!Number.isFinite(percentage) || progress == null || device == null || typeof progress === 'object' || typeof device === 'object') {
        return fail(res, 'invalid')
      }
      const userId = req.kosyncUser!.get('id') as string
      const timestamp = Math.floor(Date.now() / 1000)
      const values: Record<string, unknown> = {
        progress: String(progress),
        percentage,
        device: String(device),
        deviceId: body.device_id == null ? null : String(body.device_id),
        timestamp
      }
      const row = await KosyncProgress.findOne({ where: { userId, document } })
      // Metadata a device sends is kept; a later push without it never clears it.
      const meta = body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata) ? (body.metadata as Record<string, unknown>) : null
      if (meta) values.metadata = JSON.stringify({ ...(row?.get('metadata') ? JSON.parse(row.get('metadata') as string) : {}), ...meta })
      let holdingId = (row?.get('holdingId') as string | null) ?? null
      const file = await fileForDocument(document)
      if (!holdingId) holdingId = file?.holdingId ?? null
      // A file hash can match a book in a library this person may not open; their place is
      // still kept for KOReader, but it isn't tied to that book.
      if (holdingId && !(await canSeeHolding(await accessFor(req.kosyncUser!), holdingId))) holdingId = null
      values.holdingId = holdingId
      if (row) await row.update(values)
      else {
        try {
          await KosyncProgress.create({ userId, document, ...values })
        } catch (err) {
          // Two devices pushing a new book at the same moment: the second one updates the first's row.
          if (!(err instanceof UniqueConstraintError)) throw err
          await KosyncProgress.update(values, { where: { userId, document } })
        }
      }

      if (holdingId) {
        // Shared with every other reader, so the web app and the Kobo see where KOReader got to.
        // Saved in the form the web and phone readers open, so they land on the same line. When the
        // place can't be matched to the book, KOReader's own form is kept and they go by the percentage.
        const place = file?.holdingId === holdingId ? await placeFromKoreader(file.path, String(progress)) : null
        const event = await recordProgress({
          userId,
          holdingId,
          // KOReader sends a share between 0 and 1; anything else is held to that range.
          fraction: Math.min(1, Math.max(0, percentage)),
          locator: place ?? JSON.stringify({ type: 'koreader', progress: String(progress) }),
          finished: percentage >= 1,
          device: String(device).slice(0, 120)
        }).catch((err) => void console.error('kosync: could not record shared progress', err))
        if (event) await KosyncProgress.update({ eventId: event.get('id') }, { where: { userId, document } })
      } else if (services.queue) {
        await hashForUnknown(services.queue, !row).catch((err) => console.error('kosync: could not look for the book', err))
      }
      res.json({ document, timestamp })
    })
  )

  r.get(
    '/syncs/progress/:document',
    wrap(authenticate),
    wrap(async (req, res) => {
      const document = String(req.params.document)
      if (!validKeyField(document)) return fail(res, 'document')
      const row = await KosyncProgress.findOne({ where: { userId: req.kosyncUser!.get('id'), document } })
      const elsewhere = await readElsewhere(req.kosyncUser!, document, row)
      res.json(elsewhere ?? (row ? progressJson(row) : {}))
    })
  )

  r.use((_req, res) => void res.status(404).json({ message: 'Not found', code: 404 }))
  return r
}
