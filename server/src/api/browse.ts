import express, { type Router } from 'express'
import { requestAccess } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { classLevel } from '../library/classification.js'
import { libraryFacets } from '../library/facets.js'
import { letterStarts } from '../library/letters.js'
import { pickWork } from '../library/pick.js'
import { authorKey, cleanRules, forgiving, workOrder, type WorkRules } from '../library/work-filters.js'
import { Work } from '../model/index.js'
import { UUID } from '../ids.js'
import { loadForList, worksJson } from './library.js'
import { wrap } from './util.js'

/** Books the letter strip looks through at most. */
const LETTERS_OVER = 100_000

/** Ways of finding a book on the Library page. */
export function browseRouter(): Router {
  const r = express.Router()

  r.get(
    '/library/facets',
    requireUser,
    wrap(async (req, res) => void res.json(await libraryFacets(await requestAccess(req))))
  )

  // One level of the Dewey or Library of Congress classes, below the class given.
  r.get(
    '/library/classes',
    requireUser,
    wrap(async (req, res) => {
      const scheme = req.query.scheme === 'lcc' ? 'lcc' : 'ddc'
      res.json(await classLevel(scheme, typeof req.query.at === 'string' ? req.query.at.toUpperCase() : '', await requestAccess(req)))
    })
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
      const picked = await pickWork((await forgiving(rules, userId, access)).rules, userId, access, skip)
      if (!picked) return void res.json({ work: null })
      const [work] = await worksJson(await loadForList([picked.workId]), userId, access)
      res.json({ work, reason: picked.reason })
    })
  )

  // Where each letter starts in the list as filtered, when it is in order of title or author.
  r.get(
    '/library/letters',
    requireUser,
    wrap(async (req, res) => {
      let rules: WorkRules
      try {
        rules = cleanRules(req.query)
      } catch (err) {
        return void res.status(400).json({ error: (err as Error).message })
      }
      if (rules.sort && !['title', 'author'].includes(rules.sort)) return void res.json({ letters: [] })
      const userId = req.user!.get('id') as string
      const key = rules.sort === 'author' ? Work.sequelize!.literal(authorKey()) : 'sortTitle'
      const { where } = await forgiving(rules, userId, await requestAccess(req))
      const rows = (await Work.findAll({
        attributes: ['id', [key as never, 'k']],
        where,
        order: workOrder(rules.sort, userId),
        limit: LETTERS_OVER,
        raw: true
      })) as unknown as { k: string | null }[]
      res.json({ letters: letterStarts(rows.map((row) => row.k)) })
    })
  )

  return r
}
