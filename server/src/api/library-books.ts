import express, { type Request, type Router } from 'express'
import { requireUser } from '../auth/index.js'
import { addLibraryBook, changeLibraryBook, libraryBooksOf, removeLibraryBook } from '../library/library-books.js'
import { wrap } from './util.js'

/** Books borrowed from elsewhere, and when they are due: /api/v2/borrowed. Each person has their own. */
export function libraryBooksRouter(): Router {
  const r = express.Router()
  const json = express.json({ limit: '16kb' })
  const me = (req: Request) => req.user!.get('id') as string

  r.get('/borrowed', requireUser, wrap(async (req, res) => void res.json(await libraryBooksOf(me(req)))))
  r.post('/borrowed', json, requireUser, wrap(async (req, res) => void res.status(201).json(await addLibraryBook(me(req), req.body ?? {}))))
  r.patch(
    '/borrowed/:id',
    json,
    requireUser,
    wrap(async (req, res) => {
      const book = await changeLibraryBook(me(req), String(req.params.id), req.body ?? {})
      if (!book) return void res.status(404).json({ error: 'Not found' })
      res.json(book)
    })
  )
  r.delete(
    '/borrowed/:id',
    requireUser,
    wrap(async (req, res) => {
      if (!(await removeLibraryBook(me(req), String(req.params.id)))) return void res.status(404).json({ error: 'Not found' })
      res.status(204).end()
    })
  )
  return r
}
