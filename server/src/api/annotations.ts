import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import express, { type Router } from 'express'
import { Op } from 'sequelize'
import { requireUser } from '../auth/index.js'
import { canSeeFile, canSeeHolding, holdingAllowed, requestAccess, requireDownload, visibleWorks, type Access } from '../auth/access.js'
import { offload } from '../jobs/offload.js'
import { cleanZone } from '../journal/stats.js'
import { parseKindleClippings, parseKoreaderJson, readKoboDatabase, importAnnotations, type ImportedAnnotation } from '../importers/annotations.js'
import { toMarkdown, toReadwiseCsv } from '../library/annotation-export.js'
import { cleanAnnotationData } from '../library/annotation-data.js'
import { cleanTopics, listTopics, setTopics, topicsOf } from '../library/topics.js'
import { annotationJson, listAnnotations, softDeleteAnnotation, upsertAnnotation } from '../library/annotations.js'
import { highlightOfTheDay, skipDaily } from '../library/daily-highlight.js'
import type { PdfMark } from '../library/pdf-export.js'
import { Annotation, ANNOTATION_KINDS, Contributor, Edition, File, Holding, Work, WorkContributor, type AnnotationKind } from '../model/index.js'
import { tesseractPath } from '../physical/progress.js'
import { quoteFromPhoto } from '../physical/quote.js'
import { wrap } from './util.js'

async function titlesFor(rows: Annotation[], access?: Access, holdingWorkIds: string[] = []) {
  const ids = [...new Set([...rows.map((r) => r.get('workId') as string).filter(Boolean), ...holdingWorkIds])]
  const out = new Map<string, { title: string; author: string }>()
  if (!ids.length) return out
  const works = await Work.findAll({
    where: { [Op.and]: [{ id: { [Op.in]: ids } }, ...(access ? [visibleWorks(access)] : [])] },
    include: [{ model: WorkContributor, as: 'credits', include: [{ model: Contributor, as: 'contributor' }] }]
  })
  for (const w of works) {
    const authors = ((w.get('credits') as WorkContributor[]) ?? []).filter((c) => c.get('role') === 'author').map((c) => (c.get('contributor') as Contributor).get('name'))
    out.set(w.get('id') as string, { title: w.get('title') as string, author: authors.join(', ') })
  }
  return out
}

const IMPORT_SOURCES = ['kindle', 'kobo', 'koreader'] as const
/** Above this a PDF takes more memory to rewrite than a small server has to spare. */
const MAX_MARKED_PDF_BYTES = 300 * 1024 * 1024
const EXPORT_UUID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i

/** Each person's highlights, notes and bookmarks, whatever made them. */
export function annotationsRouter(): Router {
  const r = express.Router()
  // Room for a page of handwriting; cleanAnnotationData holds the real limit.
  const json = [requireUser, express.json({ limit: '3mb' })]

  r.get(
    '/annotations',
    ...json,
    wrap(async (req, res) => {
      const q = (k: string) => (typeof req.query[k] === 'string' ? (req.query[k] as string) : undefined)
      const rows = await listAnnotations(req.user!.get('id') as string, {
        workId: q('workId'),
        source: q('source'),
        topic: q('topic'),
        q: q('q'),
        limit: q('limit') ? Number(q('limit')) : undefined,
        offset: q('offset') ? Number(q('offset')) : undefined
      })
      // Books this person may no longer see keep only what the highlight itself says.
      const titles = await titlesFor(rows, await requestAccess(req))
      const topics = await topicsOf(req.user!.get('id') as string, rows.map((a) => a.get('id') as string))
      // A reader opening one book needs where each mark sits; the list of everything doesn't.
      const withData = !!q('workId')
      res.json({ annotations: rows.map((a) => ({
          ...annotationJson(a, withData),
          workTitle: titles.get(a.get('workId') as string)?.title ?? null,
          workAuthor: titles.get(a.get('workId') as string)?.author || null,
          topics: topics.get(a.get('id') as string) ?? []
        })) })
    })
  )
  // A passage from a print book: whether the server can read it from a photo, and the words on one.
  r.get('/annotations/photo', requireUser, (_req, res) => void res.json({ photo: !!tesseractPath() }))
  r.post(
    '/annotations/photo',
    requireUser,
    express.raw({ type: ['image/*', 'application/octet-stream'], limit: '15mb' }),
    wrap(async (req, res) => {
      if (!Buffer.isBuffer(req.body) || !req.body.length) throw new Error('Send a photo of the page')
      const workId = String(req.query.workId ?? '')
      const work = EXPORT_UUID.test(workId) ? await Work.findOne({ where: { [Op.and]: [{ id: workId }, visibleWorks(await requestAccess(req))] }, attributes: ['id', 'language'] }) : null
      res.json({ text: await quoteFromPhoto(req.body, work?.get('language') as string | null | undefined) })
    })
  )
  r.get(
    '/annotations/daily',
    ...json,
    wrap(async (req, res) => {
      const access = await requestAccess(req)
      const row = await highlightOfTheDay(req.user!.get('id') as string, access, cleanZone(req.query.tz))
      if (!row) return void res.json({ highlight: null })
      const work = (await titlesFor([row])).get(row.get('workId') as string)
      res.json({
        highlight: {
          ...annotationJson(row),
          // A copy this person may no longer use isn't named; the app then finds one they can.
          holdingId: row.get('holdingId') && (await canSeeHolding(access, row.get('holdingId') as string)) ? row.get('holdingId') : null,
          workTitle: work?.title ?? null,
          workAuthor: work?.author || null
        }
      })
    })
  )
  r.get(
    '/annotations/topics',
    ...json,
    wrap(async (req, res) => {
      res.json({ topics: await listTopics(req.user!.get('id') as string) })
    })
  )
  r.put(
    '/annotations/:id/topics',
    ...json,
    wrap(async (req, res) => {
      const id = String(req.params.id)
      const topics = cleanTopics((req.body ?? {}).topics)
      const saved = EXPORT_UUID.test(id) ? await setTopics(req.user!.get('id') as string, id, topics) : null
      if (!saved) return void res.status(404).json({ error: 'Not found' })
      res.json({ topics: saved })
    })
  )
  r.post(
    '/annotations/:id/skip-daily',
    ...json,
    wrap(async (req, res) => {
      const ok = EXPORT_UUID.test(String(req.params.id)) && (await skipDaily(req.user!.get('id') as string, String(req.params.id)))
      res.status(ok ? 204 : 404).end()
    })
  )
  r.post(
    '/annotations',
    ...json,
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as Record<string, string | undefined>
      const kind = (b.kind ?? 'highlight') as AnnotationKind
      if (!ANNOTATION_KINDS.includes(kind)) throw new Error('kind must be highlight, note, bookmark or drawing')
      if (b.externalKey !== undefined && (typeof b.externalKey !== 'string' || !b.externalKey || b.externalKey.length > 128)) throw new Error('externalKey must be 1 to 128 characters')
      if (b.workId && !(await Work.findByPk(b.workId))) throw new Error('Work not found')
      const { annotation } = await upsertAnnotation({
        userId: req.user!.get('id') as string,
        source: 'app',
        externalKey: b.externalKey,
        kind,
        workId: b.workId,
        holdingId: b.holdingId,
        text: b.text,
        note: b.note,
        locator: b.locator,
        data: 'data' in b ? cleanAnnotationData(kind, b.data) : undefined,
        chapter: b.chapter,
        color: b.color
      })
      res.status(201).json(annotationJson(annotation, true))
    })
  )
  r.patch(
    '/annotations/:id',
    ...json,
    wrap(async (req, res) => {
      const row = await Annotation.findOne({ where: { id: String(req.params.id), userId: req.user!.get('id'), deletedAt: null } })
      if (!row) return void res.status(404).json({ error: 'Not found' })
      for (const k of ['note', 'color', 'chapter', 'workId'] as const) if (k in (req.body ?? {})) row.set(k, req.body[k])
      if ('data' in (req.body ?? {})) row.set('data', cleanAnnotationData(row.get('kind') as AnnotationKind, req.body.data))
      await row.save()
      res.json(annotationJson(row, true))
    })
  )
  r.delete(
    '/annotations/:id',
    ...json,
    wrap(async (req, res) => {
      const ok = await softDeleteAnnotation(String(req.params.id), req.user!.get('id') as string)
      res.status(ok ? 204 : 404).end()
    })
  )

  // Upload the file as the request body: My Clippings.txt, KoboReader.sqlite or a KOReader JSON export.
  r.post(
    '/annotations/import/:source',
    // Sign-in first: the body is held in memory, and nobody without an account gets to send 300 MB.
    requireUser,
    express.raw({ type: () => true, limit: '300mb' }),
    wrap(async (req, res) => {
      const source = String(req.params.source) as (typeof IMPORT_SOURCES)[number]
      if (!IMPORT_SOURCES.includes(source)) throw new Error(`Import from ${IMPORT_SOURCES.join(', ')}`)
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.from('')
      if (!body.length) throw new Error('The file is empty')
      let records: ImportedAnnotation[]
      if (source === 'kindle') records = parseKindleClippings(body.toString('utf8'))
      else if (source === 'koreader') records = parseKoreaderJson(JSON.parse(body.toString('utf8')))
      else {
        const dir = mkdtempSync(path.join(os.tmpdir(), 'kobo-'))
        try {
          const file = path.join(dir, 'reader.sqlite')
          writeFileSync(file, body)
          records = await readKoboDatabase(file)
        } finally {
          rmSync(dir, { recursive: true, force: true })
        }
      }
      res.json(await importAnnotations(req.user!.get('id') as string, records))
    })
  )

  r.get(
    '/annotations/export/:format',
    ...json,
    wrap(async (req, res) => {
      const selection = req.query.ids
      const ids = typeof selection === 'string' ? selection.split(',') : undefined
      if (selection !== undefined && (!ids || ids.length > 100 || ids.some((id) => !EXPORT_UUID.test(id)))) {
        return void res.status(400).json({ error: 'Select up to 100 annotation IDs' })
      }
      const requestedRows = await listAnnotations(req.user!.get('id') as string, {
        ids,
        workId: typeof req.query.workId === 'string' ? req.query.workId : undefined,
        limit: 5000
      })
      const access = await requestAccess(req)
      const holdingIds = [...new Set(requestedRows.flatMap((row) => {
        const id = row.get('holdingId') as string | null
        return id ? [id] : []
      }))]
      const holdings = holdingIds.length ? await Holding.findAll({
        where: { id: { [Op.in]: holdingIds } },
        attributes: ['id', 'libraryId', 'editionId'],
        include: [{ model: Edition, as: 'edition', required: true, attributes: ['workId'] }]
      }) : []
      const editions = new Map(holdings.filter((h) => holdingAllowed(access, h.get('libraryId') as string | null))
        .map((h) => [h.get('id') as string, { id: h.get('editionId') as string, workId: (h.get('edition') as Edition).get('workId') as string }]))
      const titles = await titlesFor(requestedRows, access, [...editions.values()].map((edition) => edition.workId))
      const rows = requestedRows.filter((row) => {
        const workId = row.get('workId') as string | null
        const holdingId = row.get('holdingId') as string | null
        const edition = holdingId ? editions.get(holdingId) : undefined
        return (!workId || titles.has(workId)) && (!holdingId || (!!edition && titles.has(edition.workId) && (!workId || workId === edition.workId)))
      })
      const topics = await topicsOf(req.user!.get('id') as string, rows.map((row) => row.get('id') as string))
      if (req.params.format === 'json') {
        res.attachment('highlights.json').json({
          version: 1,
          annotations: rows.map((row) => {
            const annotation = annotationJson(row, true)
            const locator = annotation.locator as string | null
            const locatorKind = locator?.startsWith('epubcfi(') ? 'epubcfi' : /^(page|location):/.exec(locator ?? '')?.[1] ?? (locator ? 'opaque' : null)
            return {
              ...annotation,
              topics: topics.get(annotation.id as string) ?? [],
              bookTitle: titles.get(annotation.workId as string)?.title ?? annotation.bookTitle,
              bookAuthor: titles.get(annotation.workId as string)?.author ?? annotation.bookAuthor,
              editionId: editions.get(annotation.holdingId as string)?.id ?? null,
              locatorKind
            }
          })
        })
      } else if (req.params.format === 'markdown') {
        res.type('text/markdown').attachment('highlights.md').send(toMarkdown(rows, titles, topics))
      } else if (req.params.format === 'readwise') {
        res.type('text/csv').attachment('highlights-readwise.csv').send(toReadwiseCsv(rows, titles, topics))
      } else res.status(400).json({ error: 'Export as json, markdown or readwise' })
    })
  )

  // A copy of a PDF with this person's highlights, pinned notes and handwriting written into it.
  // The book's own file is only read.
  r.get(
    '/files/:id/with-notes',
    requireUser,
    requireDownload,
    wrap(async (req, res) => {
      const id = String(req.params.id)
      const file = EXPORT_UUID.test(id) && (await canSeeFile(await requestAccess(req), id)) ? await File.findByPk(id) : null
      const source = file?.get('path') as string | undefined
      if (!file || !source || !/\.pdf$/i.test(source)) return void res.status(404).json({ error: 'PDF not found' })
      const holdingId = file.get('holdingId') as string
      const holding = await Holding.findByPk(holdingId, { attributes: ['id'], include: [{ model: Edition, as: 'edition', required: true, attributes: ['workId'] }] })
      const workId = (holding?.get('edition') as Edition | undefined)?.get('workId') as string | undefined
      if (!workId) return void res.status(404).json({ error: 'PDF not found' })
      // The marks the reader shows on this copy: made on it, or brought in without a copy.
      const rows = await Annotation.findAll({
        where: { userId: req.user!.get('id'), workId, deletedAt: null, data: { [Op.ne]: null }, [Op.or]: [{ holdingId }, { holdingId: null }] },
        order: [['createdAt', 'ASC']]
      })
      const marks: PdfMark[] = rows.flatMap((row) => {
        const a = annotationJson(row, true)
        const page = /^page:(\d+)$/.exec((a.locator as string | null) ?? '')
        if (!page || !a.data) return []
        return [{ id: a.id as string, kind: a.kind as string, page: Number(page[1]), color: a.color as string | null, note: a.note as string | null, data: a.data as PdfMark['data'], updatedAt: new Date(a.updatedAt as Date).toISOString() }]
      })
      if (!marks.length) return void res.status(409).json({ error: 'Nothing is marked on the pages of this PDF yet' })
      let size: number
      try {
        size = statSync(source).size
      } catch {
        return void res.status(404).json({ error: 'The file is missing from the library folder' })
      }
      if (size > MAX_MARKED_PDF_BYTES) return void res.status(413).json({ error: 'This PDF is too large to make a copy with your notes' })
      const dir = mkdtempSync(path.join(os.tmpdir(), 'marked-pdf-'))
      const done = () => rmSync(dir, { recursive: true, force: true })
      try {
        const out = path.join(dir, 'copy.pdf')
        const written = await offload<number>('library/pdf-export', 'writeMarkedPdf', [source, out, marks, { author: req.user!.get('username') as string }])
        if (!written) {
          done()
          return void res.status(409).json({ error: 'Nothing is marked on the pages of this PDF yet' })
        }
        const name = (source.split(/[\\/]/).pop() ?? 'book.pdf').replace(/\.pdf$/i, '')
        res.attachment(`${name} (with notes).pdf`).type('pdf')
        res.sendFile(out, { dotfiles: 'allow', headers: { 'Cache-Control': 'private, no-store' } }, done)
      } catch (e) {
        done()
        res.status(422).json({ error: (e as Error).message })
      }
    })
  )

  return r
}
