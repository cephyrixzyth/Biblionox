import express, { type Router } from 'express'
import { requestAccess } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { libraryFacets } from '../library/facets.js'
import { pickWork } from '../library/pick.js'
import { cleanRules, type WorkRules } from '../library/work-filters.js'
import { UUID } from '../ids.js'
import { loadForList, worksJson } from './library.js'
import { wrap } from './util.js'

/** Ways of finding a book on the Library page. */
export function browseRouter(): Router {
  const r = express.Router()

  r.get(
    '/library/facets',
    requireUser,
    wrap(async (req, res) => void res.json(await libraryFacets(await requestAccess(req))))
  )

  r.get(
    '/library/pick',
    requireUser,
    wrap(async (req, res) => {
      let rules: WorkRules
      try {
        rules = cleanRules(req.query)
      } catch (err) {
        return void res.status(400).json({ error: (err as Error).message })
      }
      const userId = req.user!.get('id') as string
      const access = await requestAccess(req)
      const skip = (typeof req.query.skip === 'string' ? req.query.skip.split(',') : []).filter((x) => UUID.test(x)).slice(-100)
      const picked = await pickWork(rules, userId, access, skip)
      if (!picked) return void res.json({ work: null })
      const [work] = await worksJson(await loadForList([picked.workId]), userId, access)
      res.json({ work, reason: picked.reason })
    })
  )

  return r
}
