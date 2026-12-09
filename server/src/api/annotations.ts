import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import express, { type Router } from 'express'
import { Op } from 'sequelize'
import { requireUser } from '../auth/index.js'
import { parseKindleClippings, parseKoreaderJson, readKoboDatabase, importAnnotations, type ImportedAnnotation } from '../importers/annotations.js'
import { toMarkdown, toReadwiseCsv } from '../library/annotation-export.js'
import { annotationJson, listAnnotations, softDeleteAnnotation, upsertAnnotation } from '../library/annotations.js'
import { Annotation, ANNOTATION_KINDS, Contributor, Work, WorkContributor, type AnnotationKind } from '../model/index.js'
import { wrap } from './util.js'

async function titlesFor(rows: Annotation[]) {
  const ids = [...new Set(rows.map((r) => r.get('workId') as string).filter(Boolean))]
  const out = new Map<string, { title: string; author: string }>()
  if (!ids.length) return out
  const works = await Work.findAll({
    where: { id: { [Op.in]: ids } },
    include: [{ model: WorkContributor, as: 'credits', include: [{ model: Contributor, as: 'contributor' }] }]
  })
  for (const w of works) {
    const authors = ((w.get('credits') as WorkContributor[]) ?? []).filter((c) => c.get('role') === 'author').map((c) => (c.get('contributor') as Contributor).get('name'))
    out.set(w.get('id') as string, { title: w.get('title') as string, author: authors.join(', ') })
  }
  return out
}

const IMPORT_SOURCES = ['kindle', 'kobo', 'koreader'] as const

/** Each person's highlights, notes and bookmarks, whatever made them. */
export function annotationsRouter(): Router {
  const r = express.Router()
  const json = [express.json({ limit: '1mb' }), requireUser]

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
      res.json({ annotations: rows.map((a) => ({ ...annotationJson(a), workTitle: titles.get(a.get('workId') as string)?.title ?? null })) })
    })
  )
  r.post(
    '/annotations',
    ...json,
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as Record<string, string | undefined>
      const kind = (b.kind ?? 'highlight') as AnnotationKind
      if (!ANNOTATION_KINDS.includes(kind)) throw new Error('kind must be highlight, note or bookmark')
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
        chapter: b.chapter,
        color: b.color
      })
      res.status(201).json(annotationJson(annotation))
    })
  )
  r.patch(
    '/annotations/:id',
    ...json,
    wrap(async (req, res) => {
      const row = await Annotation.findOne({ where: { id: String(req.params.id), userId: req.user!.get('id'), deletedAt: null } })
      if (!row) return void res.status(404).json({ error: 'Not found' })
      for (const k of ['note', 'color', 'chapter', 'workId'] as const) if (k in (req.body ?? {})) row.set(k, req.body[k])
      await row.save()
      res.json(annotationJson(row))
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
    express.raw({ type: () => true, limit: '300mb' }),
    requireUser,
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
      const rows = await listAnnotations(req.user!.get('id') as string, {
        workId: typeof req.query.workId === 'string' ? req.query.workId : undefined,
        limit: 5000
      })
      const titles = await titlesFor(rows)
      if (req.params.format === 'markdown') {
        res.type('text/markdown').attachment('highlights.md').send(toMarkdown(rows, titles))
      } else if (req.params.format === 'readwise') {
        res.type('text/csv').attachment('highlights-readwise.csv').send(toReadwiseCsv(rows, titles))
      } else res.status(400).json({ error: 'Export as markdown or readwise' })
    })
  )

  return r
}
