import { createHash } from 'node:crypto'
import express, { type NextFunction, type Request, type Response, type Router } from 'express'
import { Op } from 'sequelize'
import { annotationJson, findWorkByTitle, softDeleteAnnotation, upsertAnnotation } from '../library/annotations.js'
import { latestProgressForWork, recordProgress } from '../library/progress.js'
import { accessFor, canSeeHolding, canSeeWork } from '../auth/access.js'
import { Annotation, Contributor, Edition, Holding, KosyncProgress, type User, Work, WorkContributor } from '../model/index.js'
import { fileForDocument, holdingForDocument } from './document-hash.js'
import { marksFromKoreader, placeForKoreader } from './place/index.js'
import { authenticate } from './kosync.js'

/**
 * The API the Biblionox KOReader plugin talks to, at /api/v2/koreader. It signs in the same
 * way as progress sync (user name and the MD5 of the sync password in x-auth-user and
 * x-auth-key), and names books by KOReader's document id.
 */

const wrap =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => {
    fn(req, res, next).catch((err) => {
      console.error('koreader api error', err)
      if (!res.headersSent) res.status(500).json({ error: 'Server error' })
    })
  }

interface Book {
  holdingId: string | null
  workId: string | null
}

/** Finds the book a document id means: by its hash, by an earlier sync, or by title and author. */
async function findBook(user: User, document: string, title?: string, author?: string): Promise<Book> {
  const userId = user.get('id') as string
  const access = await accessFor(user)
  let holdingId = await holdingForDocument(document)
  if (!holdingId) {
    const row = await KosyncProgress.findOne({ where: { userId, document }, attributes: ['holdingId'] })
    holdingId = (row?.get('holdingId') as string) ?? null
  }
  // A file's hash can match a book in a library this person may not open: then it is not their book.
  if (holdingId && !(await canSeeHolding(access, holdingId))) holdingId = null
  if (holdingId) {
    const holding = await Holding.findByPk(holdingId, { include: [{ model: Edition, as: 'edition', attributes: ['workId'] }] })
    return { holdingId, workId: ((holding?.get('edition') as Edition | undefined)?.get('workId') as string) ?? null }
  }
  const workId = title ? await findWorkByTitle(title, author) : null
  return { holdingId: null, workId: workId && (await canSeeWork(access, workId)) ? workId : null }
}

const MAX_ANNOTATIONS = 5000

/** A stable key for one KOReader annotation: its creation time and start position. */
const annotationKey = (document: string, a: { datetime?: unknown; pos0?: unknown; page?: unknown }) =>
  `${document}:${createHash('sha256').update(`${a.datetime ?? ''}\0${JSON.stringify(a.pos0 ?? a.page ?? '')}`).digest('hex').slice(0, 32)}`

function kindOf(a: Record<string, unknown>): 'highlight' | 'note' | 'bookmark' {
  if (!a.pos0 && !a.text) return 'bookmark'
  return a.note ? 'note' : 'highlight'
}

export function koreaderApiRouter(): Router {
  const r = express.Router()
  r.use(wrap(authenticate))
  r.use(express.json({ limit: '5mb', type: () => true }))

  const userId = (req: Request) => req.kosyncUser!.get('id') as string
  const doc = (req: Request) => {
    const d = String(req.params.document)
    return d && d.length <= 64 && !d.includes(':') ? d : null
  }

  r.get(
    '/books/:document',
    wrap(async (req, res) => {
      const document = doc(req)
      if (!document) return void res.status(400).json({ error: 'Bad document id' })
      const book = await findBook(req.kosyncUser!, document, req.query.title as string | undefined, req.query.author as string | undefined)
      if (!book.workId) return void res.json({ book: null, progress: null })
      const work = await Work.findByPk(book.workId, { include: [{ model: WorkContributor, as: 'credits', include: [{ model: Contributor, as: 'contributor' }] }] })
      const latest = await latestProgressForWork(userId(req), book.workId)
      // The exact place in KOReader's own form, when the newest position is in this same file.
      const file = latest && latest.get('holdingId') === book.holdingId ? await fileForDocument(document) : null
      const place = file?.holdingId === book.holdingId ? await placeForKoreader(file.path, latest!.get('locator') as string | null) : null
      res.json({
        book: {
          workId: book.workId,
          holdingId: book.holdingId,
          title: work?.get('title'),
          authors: ((work?.get('credits') as WorkContributor[]) ?? []).map((c) => (c.get('contributor') as Contributor).get('name'))
        },
        progress: latest
          ? {
              fraction: latest.get('fraction'),
              finished: latest.get('finished'),
              device: latest.get('device'),
              at: latest.get('at'),
              // A path into an EPUB, or a page number for a PDF or comic. Absent when only the percentage is known.
              ...(place ? { place } : {}),
              // True when the position came from another copy (the audiobook, say) of the same work.
              otherCopy: latest.get('holdingId') !== book.holdingId
            }
          : null
      })
    })
  )

  r.put(
    '/books/:document/status',
    wrap(async (req, res) => {
      const document = doc(req)
      const status = String(req.body?.status ?? '')
      if (!document || !['reading', 'finished', 'unread'].includes(status)) return void res.status(400).json({ error: 'status must be reading, finished or unread' })
      const book = await findBook(req.kosyncUser!, document, req.body?.title, req.body?.author)
      if (!book.holdingId) return void res.status(404).json({ error: 'This book is not in the library' })
      const fraction = status === 'finished' ? 1 : status === 'unread' ? 0 : Math.min(1, Math.max(0, Number(req.body?.percentage) || 0))
      await recordProgress({ userId: userId(req), holdingId: book.holdingId, fraction, finished: status === 'finished', device: String(req.body?.device ?? 'KOReader').slice(0, 120) })
      res.json({ status })
    })
  )

  // The full set of KOReader annotations for one book. Ones KOReader no longer has are removed.
  r.put(
    '/books/:document/annotations',
    wrap(async (req, res) => {
      const document = doc(req)
      const list = req.body?.annotations
      if (!document || !Array.isArray(list) || list.length > MAX_ANNOTATIONS) return void res.status(400).json({ error: 'annotations must be a list' })
      const uid = userId(req)
      const title = typeof req.body.title === 'string' ? req.body.title.slice(0, 500) : null
      const author = typeof req.body.author === 'string' ? req.body.author.slice(0, 255) : null
      const book = await findBook(req.kosyncUser!, document, title ?? undefined, author ?? undefined)
      const keep = new Set<string>()
      const marks = (list as unknown[]).filter((raw): raw is Record<string, unknown> => !!raw && typeof raw === 'object')
      // Where each one sits, in the form the web and phone readers open and draw, when this is the library's own file.
      const file = book.holdingId ? await fileForDocument(document) : null
      const places = file?.holdingId === book.holdingId ? await marksFromKoreader(file.path, marks) : []
      for (const [i, a] of marks.entries()) {
        const externalKey = annotationKey(document, a)
        keep.add(externalKey)
        const created = typeof a.datetime === 'string' ? new Date(a.datetime.replace(' ', 'T')) : undefined
        await upsertAnnotation({
          userId: uid,
          source: 'koreader',
          externalKey,
          kind: kindOf(a),
          workId: book.workId,
          holdingId: book.holdingId,
          text: typeof a.text === 'string' ? a.text : null,
          note: typeof a.note === 'string' ? a.note : null,
          chapter: typeof a.chapter === 'string' ? a.chapter.slice(0, 500) : null,
          color: typeof a.color === 'string' ? a.color.slice(0, 30) : null,
          locator: places[i] ?? JSON.stringify({ type: 'koreader', document, pos0: a.pos0 ?? null, pos1: a.pos1 ?? null, page: a.page ?? a.pageno ?? null }),
          bookTitle: title,
          bookAuthor: author,
          createdAt: created && !Number.isNaN(created.getTime()) ? created : undefined
        })
      }
      const existing = await Annotation.findAll({ where: { userId: uid, source: 'koreader', externalKey: { [Op.like]: `${document}:%` }, deletedAt: null } })
      let deleted = 0
      for (const row of existing) {
        if (keep.has(row.get('externalKey') as string)) continue
        if (await softDeleteAnnotation(row.get('id') as string, uid)) deleted++
      }
      res.json({ saved: keep.size, deleted, matched: Boolean(book.workId) })
    })
  )

  // Highlights for the same book from every source, for reading alongside KOReader's own.
  r.get(
    '/books/:document/annotations',
    wrap(async (req, res) => {
      const document = doc(req)
      if (!document) return void res.status(400).json({ error: 'Bad document id' })
      const book = await findBook(req.kosyncUser!, document, req.query.title as string | undefined, req.query.author as string | undefined)
      if (!book.workId) return void res.json({ annotations: [] })
      const rows = await Annotation.findAll({ where: { userId: userId(req), workId: book.workId, deletedAt: null, kind: { [Op.ne]: 'drawing' } }, order: [['createdAt', 'ASC']], limit: MAX_ANNOTATIONS })
      res.json({ annotations: rows.map((a) => annotationJson(a)) })
    })
  )

  return r
}
