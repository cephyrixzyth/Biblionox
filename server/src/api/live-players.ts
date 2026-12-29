import express, { type Request, type Response, type Router } from 'express'
import { canSeeHolding, requestAccess } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { UUID } from '../ids.js'
import { actInRoom, findRoom, forgetPlayer, leaveRoom, openRoom, playersOf, tellPlayer, waitForCommands, waitInRoom } from '../library/live-players.js'
import { Edition, Holding } from '../model/index.js'
import { notGuest, notKids, wrap } from './util.js'

/** A person's own players, and listening together: /api/v2/listening/players and /api/v2/listening/rooms. */
export function livePlayersRouter(): Router {
  const r = express.Router()
  const json = express.json({ limit: '16kb' })
  const me = (req: Request) => req.user!.get('id') as string
  const name = (req: Request) => req.user!.get('username') as string
  const closed = (res: Response) => (stop: () => void) => void res.on('close', () => !res.writableFinished && stop())
  const place = (v: unknown) => {
    if (typeof v !== 'string' || !UUID.test(v)) throw Object.assign(new Error('Not found'), { name: 'NotFound' })
    return v
  }

  r.get('/listening/players', requireUser, wrap(async (req, res) => void res.json({ players: playersOf(me(req)) })))
  r.post('/listening/players/:id/wait', json, requireUser, wrap(async (req, res) => void res.json({ commands: await waitForCommands(me(req), place(req.params.id), req.body ?? {}, closed(res)) })))
  r.post(
    '/listening/players/:id/do',
    json,
    requireUser,
    wrap(async (req, res) => {
      tellPlayer(me(req), place(req.params.id), req.body ?? {})
      res.status(204).end()
    })
  )
  r.delete(
    '/listening/players/:id',
    requireUser,
    wrap(async (req, res) => {
      forgetPlayer(me(req), place(req.params.id))
      res.status(204).end()
    })
  )

  // Only those who could play the book anyway can be in its room.
  const room = async (req: Request) => {
    const found = findRoom(String(req.params.code))
    if (!(await canSeeHolding(await requestAccess(req), found.holdingId))) throw Object.assign(new Error('This book is not in your library'), { name: 'NotFound' })
    return found
  }
  const shared = [json, requireUser, notGuest, notKids]
  r.post(
    '/listening/rooms',
    ...shared,
    wrap(async (req, res) => {
      const holdingId = place(req.body?.holdingId)
      const holding = (await canSeeHolding(await requestAccess(req), holdingId)) ? await Holding.findByPk(holdingId, { include: [{ model: Edition, as: 'edition', attributes: ['workId'] }] }) : null
      if (!holding) return void res.status(404).json({ error: 'Not found' })
      res.status(201).json(openRoom(name(req), { holdingId, workId: (holding.get('edition') as Edition).get('workId') as string, state: req.body?.state }))
    })
  )
  r.post(
    '/listening/rooms/:code/wait',
    ...shared,
    wrap(async (req, res) => void res.json(await waitInRoom(await room(req), place(req.body?.place), name(req), Number(req.body?.since) || 0, closed(res))))
  )
  r.put('/listening/rooms/:code', ...shared, wrap(async (req, res) => void res.json(actInRoom(await room(req), name(req), req.body?.state))))
  r.delete(
    '/listening/rooms/:code/:place',
    ...shared,
    wrap(async (req, res) => {
      leaveRoom(await room(req), place(req.params.place))
      res.status(204).end()
    })
  )
  return r
}
