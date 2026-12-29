import express, { type Router } from 'express'
import { Op, type WhereOptions } from 'sequelize'
import { requireUser } from '../auth/index.js'
import { canSeeWork, holdingAllowed, requestAccess, visibleWorks, visibleWorkSql, type Access } from '../auth/access.js'
import { adminOnly, wrap } from './util.js'
import { Annotation, BookText, BookTextFile, Contributor, Edition, File, Holding, Job, ReadingShelf, Series, Setting, Work } from '../model/index.js'
import { artifactIsCurrent, pdfOcrDirectory, pdfOcrRecord } from '../ocr/store.js'
import type { JobQueue } from '../jobs/queue.js'
import { FULL_TEXT_SETTING, fullTextEnabled, indexSoon, SEARCH_INDEX_JOB } from '../search/indexer.js'
import { textFacts } from '../search/facts.js'
import { queryTerms, snippet } from '../search/text.js'
import { parseQuery } from '../search/fields.js'
import { correctQuery } from '../search/forgive.js'
import { fieldSql } from '../search/where.js'
import { loadForList, worksJson } from './library.js'
import { UUID } from '../ids.js'



const q = (n: string) => Work.sequelize!.getQueryInterface().quoteIdentifier(n)
const esc = (v: string) => Work.sequelize!.escape(v)
/** LOWER(column) LIKE '%term%', the same on every database. */
const lowerLike = (column: string, term: string) => `LOWER(${column}) LIKE ${esc(`%${term}%`)}`

/** Books (not wanted-only ones) whose title, subtitle, author, series or ISBN has every word. */
async function findWorks(terms: string[], limit: number, access: Access, fields: string[] = []) {
  const id = `${q('Work')}.${q('id')}`
  const isbn = terms.length === 1 && /^[0-9x-]{10,17}$/i.test(terms[0]) ? terms[0].replace(/-/g, '') : null
  const perTerm = terms.map((t) =>
    Work.sequelize!.literal(
      `(${lowerLike(`${q('Work')}.${q('title')}`, t)} OR ${lowerLike(`${q('Work')}.${q('subtitle')}`, t)}` +
        ` OR ${id} IN (SELECT l.${q('workId')} FROM ${q('work_contributors')} l JOIN ${q('contributors')} p ON p.${q('id')} = l.${q('contributorId')} WHERE ${lowerLike(`p.${q('name')}`, t)})` +
        ` OR ${id} IN (SELECT l.${q('workId')} FROM ${q('work_series')} l JOIN ${q('series')} s ON s.${q('id')} = l.${q('seriesId')} WHERE ${lowerLike(`s.${q('name')}`, t)})` +
        ` OR ${id} IN (SELECT a.${q('workId')} FROM ${q('work_parts')} a WHERE ${lowerLike(`a.${q('title')}`, t)} OR ${lowerLike(`a.${q('authors')}`, t)}))`
    )
  )
  const where: WhereOptions = {
    [Op.and]: [
      { [Op.or]: [{ status: null }, { status: { [Op.notIn]: ['wanted', 'upcoming'] } }] },
      visibleWorks(access),
      ...fields.map((sql) => Work.sequelize!.literal(sql)),
      isbn ? { [Op.or]: [{ [Op.and]: perTerm }, Work.sequelize!.literal(`${id} IN (SELECT e.${q('workId')} FROM ${q('editions')} e WHERE e.${q('isbn')} = ${esc(isbn)})`)] } : { [Op.and]: perTerm }
    ]
  }
  const [total, rows] = await Promise.all([Work.count({ where }), Work.findAll({ where, attributes: ['id'], order: [['sortTitle', 'ASC'], ['id', 'ASC']], limit })])
  return { total, ids: rows.map((r) => r.get('id') as string) }
}

async function findPeople(kind: 'authors' | 'series', terms: string[], limit: number, access: Access) {
  const model = (kind === 'series' ? Series : Contributor) as typeof Series
  const alias = kind === 'series' ? 'Series' : 'Contributor'
  const base =
    kind === 'series'
      ? `FROM ${q('work_series')} l WHERE l.${q('seriesId')} = ${q(alias)}.${q('id')}`
      : `FROM ${q('work_contributors')} l WHERE l.${q('contributorId')} = ${q(alias)}.${q('id')}`
  // Only count (and only show) people with books this person may see.
  const visible = visibleWorkSql(access, `l.${q('workId')}`, `(SELECT w.${q('ageRating')} FROM ${q('works')} w WHERE w.${q('id')} = l.${q('workId')})`)
  const link = visible ? `${base} AND ${visible}` : base
  const rows = await model.findAll({
    attributes: ['id', 'name', [Work.sequelize!.literal(`(SELECT COUNT(*) ${link})`), 'books']],
    where: { [Op.and]: [Work.sequelize!.literal(`EXISTS (SELECT 1 ${link})`), ...terms.map((t) => Work.sequelize!.literal(lowerLike(`${q(alias)}.${q('name')}`, t)))] },
    order: [['name', 'ASC'], ['id', 'ASC']],
    limit
  })
  return rows.map((r) => ({ id: r.get('id') as string, name: r.get('name') as string, books: Number(r.get('books')) }))
}

/** Where each file is now: its holding and work (books can be merged after their text was read). */
async function placeOf(fileIds: string[]) {
  const files = await File.findAll({
    where: { id: { [Op.in]: fileIds } },
    attributes: ['id', 'holdingId'],
    include: [{ model: Holding, as: 'holding', attributes: ['id', 'libraryId'], include: [{ model: Edition, as: 'edition', attributes: ['workId'] }] }]
  })
  return new Map(
    files.map((f) => {
      const holding = f.get('holding') as Holding
      return [f.get('id') as string, { holdingId: f.get('holdingId') as string, libraryId: holding.get('libraryId') as string | null, workId: (holding.get('edition') as Edition).get('workId') as string }]
    })
  )
}

/** Passages inside books with every word, a few per book. */
async function findInside(terms: string[], access: Access, options: { workId?: string; perBook: number; limit: number; ocrDirectory?: string }) {
  const visible = visibleWorkSql(access, `${q('BookText')}.${q('workId')}`, `(SELECT w.${q('ageRating')} FROM ${q('works')} w WHERE w.${q('id')} = ${q('BookText')}.${q('workId')})`)
  const where: WhereOptions = { [Op.and]: [...terms.map((t) => ({ norm: { [Op.like]: `%${t}%` } })), ...(visible ? [Work.sequelize!.literal(visible)] : [])] }
  if (options.workId) Object.assign(where, { workId: options.workId })
  const rows = await BookText.findAll({
    where,
    attributes: ['id', 'textFileId', 'workId', 'seq', 'href', 'chapter', 'text'],
    order: [['workId', 'ASC'], ['seq', 'ASC']],
    limit: options.workId ? options.limit : options.limit * options.perBook
  })
  const textFiles = new Map(
    (await BookTextFile.findAll({ where: { id: { [Op.in]: [...new Set(rows.map((r) => r.get('textFileId') as string))] } }, attributes: ['id', 'fileId'] })).map((t) => [t.get('id') as string, t.get('fileId') as string])
  )
  const places = await placeOf([...new Set(textFiles.values())])
  const perWork = new Map<string, number>()
  const currentPdfs = new Map<string, boolean>()
  const hits = []
  for (const r of rows) {
    const fileId = textFiles.get(r.get('textFileId') as string)
    const place = fileId ? places.get(fileId) : undefined
    if (!place || !holdingAllowed(access, place.libraryId)) continue
    const href = r.get('href') as string | null
    if (fileId && href && /^page:\d+$/.test(href)) {
      if (!currentPdfs.has(fileId)) {
        const [file, { job }] = await Promise.all([File.findByPk(fileId), pdfOcrRecord(fileId)])
        currentPdfs.set(fileId, !!(file && job && await artifactIsCurrent(file, job, options.ocrDirectory ?? pdfOcrDirectory())))
      }
      if (!currentPdfs.get(fileId)) continue
    }
    const n = perWork.get(place.workId) ?? 0
    if (!options.workId && n >= options.perBook) continue
    if (!options.workId && !perWork.has(place.workId) && perWork.size >= options.limit) continue
    perWork.set(place.workId, n + 1)
    hits.push({ workId: place.workId, holdingId: place.holdingId, fileId, href, chapter: r.get('chapter'), seq: r.get('seq'), snippet: snippet(r.get('text') as string, terms) })
  }
  return hits
}

/** /api/v2/search: one box for the whole library, and full text inside books. */
export function searchRouter(options: { queue?: JobQueue; pdfOcr?: { directory: string } } = {}): Router {
  const r = express.Router()
  r.use('/search', express.json({ limit: '10kb' }), requireUser)

  // How long a book is in words, and how easy it reads.
  r.get(
    '/works/:id/text-facts',
    requireUser,
    wrap(async (req, res) => {
      const id = String(req.params.id)
      const access = await requestAccess(req)
      if (!UUID.test(id) || !(await canSeeWork(access, id))) return void res.status(404).json({ error: 'Not found' })
      res.json(await textFacts(access, id))
    })
  )

  r.get(
    '/search',
    wrap(async (req, res) => {
      const raw = typeof req.query.q === 'string' ? req.query.q.slice(0, 200) : ''
      const userId = req.user!.get('id') as string
      const access = await requestAccess(req)
      const limit = Math.min(50, Math.max(1, Number(req.query.limit ?? 12) || 12))
      const include = typeof req.query.include === 'string' ? new Set(req.query.include.split(',')) : null
      const want = (k: string) => !include || include.has(k)
      /** One pass over everything for a search as written. */
      const run = async (text: string) => {
        const parsed = parseQuery(text)
        const terms = queryTerms(parsed.rest)
        const fields = fieldSql(parsed)
        // Field words are about books, so only books are listed then.
        const books = fields.length > 0
        const nothing = { terms, works: { total: 0, ids: [] as string[] }, authors: [], series: [], highlights: [] as Annotation[], shelves: [] as ReadingShelf[], inside: [] }
        if (!terms.length && !books) return nothing
        if (books) {
          const shown = [...terms, ...parsed.fields.map((f) => f.value), ...parsed.years.map((y) => String(y.from))]
          return { ...nothing, terms: shown, works: want('works') ? await findWorks(terms, limit, access, fields) : nothing.works }
        }

        const [works, authors, series, highlights, shelves, inside] = await Promise.all([
        want('works') ? findWorks(terms, limit, access) : { total: 0, ids: [] },
        want('authors') ? findPeople('authors', terms, 8, access) : [],
        want('series') ? findPeople('series', terms, 8, access) : [],
        want('highlights')
          ? Annotation.findAll({
              where: {
                userId,
                deletedAt: null,
                [Op.and]: terms.map((t) => Work.sequelize!.literal(`(${lowerLike(q('text'), t)} OR ${lowerLike(q('note'), t)} OR ${lowerLike(q('bookTitle'), t)})`))
              },
              order: [['updatedAt', 'DESC']],
              limit: 10
            })
          : [],
        want('shelves') ? ReadingShelf.findAll({ where: { userId, [Op.and]: terms.map((t) => Work.sequelize!.literal(lowerLike(q('name'), t))) }, order: [['name', 'ASC']], limit: 8 }) : [],
          want('inside') && (await fullTextEnabled()) ? findInside(terms, access, { perBook: 3, limit: 10, ocrDirectory: options.pdfOcr?.directory }) : []
        ])
        return { terms, works, authors, series, highlights, shelves, inside }
      }
      const empty = (r: Awaited<ReturnType<typeof run>>) => !r.works.total && !r.authors.length && !r.series.length && !r.highlights.length && !r.shelves.length && !r.inside.length

      let found = await run(raw)
      let corrected: string | null = null
      // Only when the search as written finds nothing at all.
      if (empty(found) && found.terms.length) {
        const better = await correctQuery(raw, access)
        const again = better ? await run(better) : null
        if (again && !empty(again)) {
          found = again
          corrected = better
        }
      }
      const { terms, works, authors, series, highlights, shelves, inside } = found
      const insideWorks = await loadForList([...new Set(inside.map((h) => h.workId))])
      const titles = new Map(insideWorks.map((w) => [w.get('id') as string, w.get('title') as string]))
      res.json({
        q: raw,
        ...(corrected ? { corrected } : {}),
        terms,
        totalWorks: works.total,
        works: await worksJson(await loadForList(works.ids), userId),
        authors,
        series,
        highlights: highlights.map((a) => ({
          id: a.get('id'),
          workId: a.get('workId'),
          holdingId: a.get('holdingId'),
          kind: a.get('kind'),
          text: a.get('text'),
          note: a.get('note'),
          locator: a.get('locator'),
          chapter: a.get('chapter'),
          bookTitle: a.get('bookTitle') ?? (a.get('workId') ? titles.get(a.get('workId') as string) : null) ?? null
        })),
        shelves: shelves.map((s) => ({ id: s.get('id'), name: s.get('name'), kind: s.get('kind') })),
        inside: inside.map((h) => ({ ...h, title: titles.get(h.workId) ?? null })),
        fullText: await fullTextEnabled()
      })
    })
  )

  // Every passage in one book with the words, for the reader's search panel.
  r.get(
    '/search/inside/:workId',
    wrap(async (req, res) => {
      const workId = String(req.params.workId)
      if (!UUID.test(workId)) return void res.status(404).json({ error: 'Not found' })
      const terms = queryTerms(typeof req.query.q === 'string' ? req.query.q.slice(0, 200) : '')
      res.json({ terms, hits: terms.length && await fullTextEnabled() ? await findInside(terms, await requestAccess(req), { workId, perBook: 200, limit: 200, ocrDirectory: options.pdfOcr?.directory }) : [] })
    })
  )

  // How far the text index has got (admins), and switching it off or on.
  r.get(
    '/search/status',
    adminOnly,
    wrap(async (req, res) => {
      const count = (status: string) => BookTextFile.count({ where: { status } })
      const [done, empty, failed, passages, running] = await Promise.all([count('done'), count('empty'), count('failed'), BookText.count(), Job.count({ where: { type: SEARCH_INDEX_JOB, status: 'running' } })])
      const problems = await BookTextFile.findAll({ where: { status: 'failed' }, order: [['indexedAt', 'DESC']], limit: 20, attributes: ['fileId', 'workId', 'error'] })
      res.json({ enabled: await fullTextEnabled(), books: done, empty, failed, passages, running: running > 0, problems: problems.map((p) => ({ fileId: p.get('fileId'), workId: p.get('workId'), error: p.get('error') })) })
    })
  )

  r.put(
    '/search/status',
    adminOnly,
    wrap(async (req, res) => {
      if (typeof req.body?.enabled !== 'boolean') return void res.status(400).json({ error: 'enabled must be true or false' })
      await Setting.upsert({ key: FULL_TEXT_SETTING, value: req.body.enabled ? 'on' : 'off' })
      // Turning it off frees the space the text took.
      if (!req.body.enabled) {
        await BookText.destroy({ where: {} })
        await BookTextFile.destroy({ where: {} })
      } else if (options.queue) await indexSoon(options.queue)
      res.json({ enabled: req.body.enabled })
    })
  )

  // Reads new and changed books now rather than at the next six-hourly run.
  r.post(
    '/search/reindex',
    adminOnly,
    wrap(async (req, res) => {
      if (!options.queue) return void res.status(503).json({ error: 'Job queue is not running' })
      if (req.body?.all === true) await BookTextFile.update({ size: -1 }, { where: {} })
      await indexSoon(options.queue)
      res.status(202).json({ ok: true })
    })
  )

  return r
}
