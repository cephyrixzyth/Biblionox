import express, { type Request, type Router } from 'express'
import { requestAccess } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { createChallenge, finishedBooks, joinChallenge, listChallenges, openChallenge, openChallenges, removeChallenge, setPrompt } from '../journal/challenges.js'
import { notKids, wrap } from './util.js'

const me = (req: Request) => req.user!.get('id') as string

/** Each person's reading challenges: /api/v2/challenges. */
export function challengesRouter(): Router {
  const r = express.Router()
  r.use('/challenges', express.json({ limit: '256kb' }), requireUser)

  r.get(
    '/challenges',
    wrap(async (req, res) => {
      res.json({ challenges: await listChallenges(me(req), await requestAccess(req)) })
    })
  )
  r.post(
    '/challenges',
    wrap(async (req, res) => {
      res.status(201).json(await createChallenge(me(req), await requestAccess(req), req.body ?? {}))
    })
  )
  r.get(
    '/challenges/books',
    wrap(async (req, res) => {
      res.json({ books: await finishedBooks(me(req), await requestAccess(req)) })
    })
  )
  r.get(
    '/challenges/open',
    wrap(async (req, res) => {
      res.json({ challenges: req.user!.get('kidsMode') ? [] : await openChallenges(me(req)) })
    })
  )
  r.post(
    '/challenges/open/:id',
    notKids,
    wrap(async (req, res) => {
      const card = await joinChallenge(me(req), await requestAccess(req), String(req.params.id))
      if (!card) return void res.status(404).json({ error: 'Not found' })
      res.status(201).json(card)
    })
  )
  r.patch(
    '/challenges/:id',
    notKids,
    wrap(async (req, res) => {
      const card = await openChallenge(me(req), await requestAccess(req), String(req.params.id), req.body?.open)
      if (!card) return void res.status(404).json({ error: 'Not found' })
      res.json(card)
    })
  )
  r.put(
    '/challenges/:id/prompts/:promptId',
    wrap(async (req, res) => {
      const card = await setPrompt(me(req), await requestAccess(req), String(req.params.id), String(req.params.promptId), req.body ?? {})
      if (!card) return void res.status(404).json({ error: 'Not found' })
      res.json(card)
    })
  )
  r.delete(
    '/challenges/:id',
    wrap(async (req, res) => {
      if (!(await removeChallenge(me(req), String(req.params.id)))) return void res.status(404).json({ error: 'Not found' })
      res.status(204).end()
    })
  )
  return r
}
