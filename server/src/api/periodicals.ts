import express, { type Router } from 'express'
import { canSeeWork, holdingAllowed, requestAccess } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { findPeriodicalCover, listPeriodicalIssues } from '../library/periodicals.js'
import { Library } from '../model/index.js'
import { wrap } from './util.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function periodicalsRouter(): Router {
  const r = express.Router()
  r.get(
    '/periodicals/:libraryId',
    requireUser,
    wrap(async (req, res) => {
      const libraryId = String(req.params.libraryId)
      const access = await requestAccess(req)
      const library = UUID.test(libraryId) && holdingAllowed(access, libraryId) ? await Library.findByPk(libraryId) : null
      if (library?.get('type') !== 'periodicals') return void res.status(404).json({ error: 'Periodical library not found' })
      const seriesId = typeof req.query.seriesId === 'string' ? req.query.seriesId : undefined
      if (seriesId && !UUID.test(seriesId)) throw new Error('Invalid publication id')
      const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 200) : ''
      const limit = Math.min(100, Math.max(1, Math.trunc(Number(req.query.limit)) || 60))
      const offset = Math.min(1_000_000, Math.max(0, Math.trunc(Number(req.query.offset)) || 0))
      res.json(await listPeriodicalIssues(access, libraryId, { q, seriesId, limit, offset }))
    })
  )
  r.get(
    '/periodicals/:libraryId/issues/:workId/cover',
    requireUser,
    wrap(async (req, res) => {
      const { libraryId, workId } = req.params as Record<string, string>
      const access = await requestAccess(req)
      if (UUID.test(libraryId) && UUID.test(workId) && holdingAllowed(access, libraryId) && await canSeeWork(access, workId)) {
        const cover = await findPeriodicalCover(workId, libraryId)
        if (cover) {
          res.setHeader('X-Content-Type-Options', 'nosniff')
          res.sendFile(cover, { dotfiles: 'allow', headers: { 'Cache-Control': 'private, no-store' } })
          return
        }
      }
      res.status(404).end()
    })
  )
  return r
}
