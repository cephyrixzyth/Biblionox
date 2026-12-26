import express, { type Router } from 'express'
import { requestAccess } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { libraryFacets } from '../library/facets.js'
import { wrap } from './util.js'

/** Ways of finding a book on the Library page. */
export function browseRouter(): Router {
  const r = express.Router()

  r.get(
    '/library/facets',
    requireUser,
    wrap(async (req, res) => void res.json(await libraryFacets(await requestAccess(req))))
  )

  return r
}
