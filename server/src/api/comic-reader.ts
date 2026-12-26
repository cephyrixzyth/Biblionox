import express, { type Request, type Response, type Router } from 'express'
import { canSeeHolding, requestAccess } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { UUID } from '../ids.js'
import { neighboursFor } from '../reading/comic-neighbours.js'
import { resetView, saveView, viewFor } from '../reading/comic-view.js'
import { wrap } from './util.js'

/** A demo server's guest account can look but not keep anything. */
function notGuest(req: Request, res: Response): boolean {
  if (req.user!.get('role') !== 'guest') return true
  res.status(403).json({ error: 'Not allowed for this account' })
  return false
}

/** What the browser's comic reader needs beyond the file itself. */
export function comicReaderRouter(): Router {
  const r = express.Router()
  const json = express.json({ limit: '50kb' })
  const me = (req: Request) => req.user!.get('id') as string

  /** The holding asked for, if this person may see it; otherwise answers 404. */
  async function holding(req: Request, res: Response): Promise<string | null> {
    const id = String(req.params.id)
    if (UUID.test(id) && (await canSeeHolding(await requestAccess(req), id))) return id
    res.status(404).json({ error: 'Not found' })
    return null
  }

  r.get(
    '/holdings/:id/reading-view',
    requireUser,
    wrap(async (req, res) => {
      const id = await holding(req, res)
      if (id) res.json(await viewFor(me(req), id))
    })
  )

  r.put(
    '/holdings/:id/reading-view',
    requireUser,
    json,
    wrap(async (req, res) => {
      if (!notGuest(req, res)) return
      const id = await holding(req, res)
      if (id) res.json(await saveView(me(req), id, req.body?.scope, req.body?.view))
    })
  )

  r.delete(
    '/holdings/:id/reading-view',
    requireUser,
    wrap(async (req, res) => {
      if (!notGuest(req, res)) return
      const id = await holding(req, res)
      if (id) res.json(await resetView(me(req), id))
    })
  )

  r.get(
    '/holdings/:id/neighbours',
    requireUser,
    wrap(async (req, res) => {
      const id = await holding(req, res)
      if (!id) return
      const list = typeof req.query.list === 'string' && UUID.test(req.query.list) ? req.query.list : undefined
      res.json(await neighboursFor(await requestAccess(req), id, list))
    })
  )

  return r
}
