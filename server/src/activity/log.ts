import type { NextFunction, Request, Response } from 'express'
import { Op } from 'sequelize'
import { ActivityEvent } from '../model/index.js'

/**
 * The activity log: who changed what in the library. Changes made through the API are written
 * by the middleware below; the server's own work (scans, merges) by record().
 *
 * Only changes to the shared library are kept. A person's own reading (places, highlights,
 * ratings, vocabulary) is theirs and stays out of it.
 */

const SHARED = [
  /^\/admin\//,
  /^\/setup$/,
  /^\/works\/[^/]+\/(?!metadata\/search$|feeds$)/,
  /^\/works\/[^/]+$/,
  /^\/holdings\//,
  /^\/inbox\//,
  /^\/rename\/(apply|undo)$/,
  /^\/health\/fix$/,
  /^\/duplicates\//,
  /^\/calibre\//,
  /^\/(metadata|opf)\/write$/,
  /^\/physical\/(copies|loans|rooms|shelves)/,
  /^\/acquisition\/(?!calendar)/,
  /^\/requests/,
  /^\/comics\/(arcs|sources|follows|chapters)/,
  /^\/plugins\//,
  /^\/stores\//,
  /^\/podcasts(\/[^/]+)?(\/refresh)?$/,
  /^\/discover\/(add|sources|settings)/,
  /^\/search\/reindex$/,
  /^\/notifications\/(settings)$/
]
// Never these: previews and lookups that change nothing.
const NOT = /\/(preview|lookup|test|search)$|^\/physical\/labels/

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The book a request is about, if it says. */
function workOf(req: Request): string | null {
  const m = /^\/works\/([^/]+)/.exec(req.path)
  if (m && UUID.test(m[1])) return m[1]
  const body = (req.body ?? {}) as Record<string, unknown>
  for (const k of ['workId', 'keep']) if (typeof body[k] === 'string' && UUID.test(body[k] as string)) return body[k] as string
  return null
}

/** Records a change made by the server itself, or by code that knows better than the route. */
export async function record(action: string, options: { userId?: string | null; username?: string | null; workId?: string | null; summary?: string | null } = {}) {
  try {
    await ActivityEvent.create({ at: new Date(), action: action.slice(0, 120), userId: options.userId ?? null, username: options.username ?? null, workId: options.workId ?? null, summary: options.summary?.slice(0, 2000) ?? null })
  } catch (err) {
    // The log must never break the change it describes.
    console.error('activity log', err)
  }
}

/** Mounted on /api/v2: writes a line for each successful change to the shared library. */
export function activityLog(req: Request, res: Response, next: NextFunction) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next()
  const p = req.path
  if (!SHARED.some((re) => re.test(p)) || NOT.test(p)) return next()
  res.on('finish', () => {
    if (res.statusCode >= 400 || !req.user) return
    void record(`${req.method} ${p.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, ':id')}`, {
      userId: req.user.get('id') as string,
      username: req.user.get('username') as string,
      workId: workOf(req),
      summary: typeof res.locals.activity === 'string' ? res.locals.activity : null
    })
  })
  next()
}

export async function activity(options: { workId?: string; before?: Date; limit?: number } = {}) {
  const rows = await ActivityEvent.findAll({
    where: { ...(options.workId ? { workId: options.workId } : {}), ...(options.before ? { at: { [Op.lt]: options.before } } : {}) },
    order: [['at', 'DESC']],
    limit: Math.min(options.limit ?? 100, 500)
  })
  return rows.map((r) => ({ id: r.get('id'), at: r.get('at'), username: r.get('username'), action: r.get('action'), workId: r.get('workId'), summary: r.get('summary') }))
}

/** Days the activity log is kept, from ACTIVITY_DAYS. 0 keeps everything. */
export function activityDays(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.ACTIVITY_DAYS
  if (raw === undefined || raw.trim() === '') return 365
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 365
}

export async function tidyActivity(now = Date.now()) {
  const days = activityDays()
  if (!days) return 0
  return ActivityEvent.destroy({ where: { at: { [Op.lt]: new Date(now - days * 86_400_000) } } })
}
