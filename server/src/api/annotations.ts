import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import express, { type Router } from 'express'
import { Op } from 'sequelize'
import { requireUser } from '../auth/index.js'
import { holdingAllowed, requestAccess, visibleWorks, type Access } from '../auth/access.js'
import { parseKindleClippings, parseKoreaderJson, readKoboDatabase, importAnnotations, type ImportedAnnotation } from '../importers/annotations.js'
import { toMarkdown, toReadwiseCsv } from '../library/annotation-export.js'
import { cleanAnnotationData } from '../library/annotation-data.js'
import { annotationJson, listAnnotations, softDeleteAnnotation, upsertAnnotation } from '../library/annotations.js'
import { Annotation, ANNOTATION_KINDS, Contributor, Edition, Holding, Work, WorkContributor, type AnnotationKind } from '../model/index.js'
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
        q: q('q'),
        limit: q('limit') ? Number(q('limit')) : undefined,
        offset: q('offset') ? Number(q('offset')) : undefined
      })
      const titles = await titlesFor(rows)
      // A reader opening one book needs where each mark sits; the list of everything doesn't.
      const withData = !!q('workId')
      res.json({ annotations: rows.map((a) => ({ ...annotationJson(a, withData), workTitle: titles.get(a.get('workId') as string)?.title ?? null })) })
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
      if (req.params.format === 'json') {
        res.attachment('highlights.json').json({
          version: 1,
          annotations: rows.map((row) => {
            const annotation = annotationJson(row, true)
            const locator = annotation.locator as string | null
            const locatorKind = locator?.startsWith('epubcfi(') ? 'epubcfi' : /^(page|location):/.exec(locator ?? '')?.[1] ?? (locator ? 'opaque' : null)
            return {
              ...annotation,
              bookTitle: titles.get(annotation.workId as string)?.title ?? annotation.bookTitle,
              bookAuthor: titles.get(annotation.workId as string)?.author ?? annotation.bookAuthor,
              editionId: editions.get(annotation.holdingId as string)?.id ?? null,
              locatorKind
            }
          })
        })
      } else if (req.params.format === 'markdown') {
        res.type('text/markdown').attachment('highlights.md').send(toMarkdown(rows, titles))
      } else if (req.params.format === 'readwise') {
        res.type('text/csv').attachment('highlights-readwise.csv').send(toReadwiseCsv(rows, titles))
      } else res.status(400).json({ error: 'Export as json, markdown or readwise' })
    })
  )

  return r
}
