import type { Request, Response, Router } from 'express'
import { Op } from 'sequelize'
import { canSeeWork, requestAccess } from '../auth/access.js'
import { shelfQuery } from '../api/shelves.js'
import { wrap } from '../api/util.js'
import { ReadingShelf, ReadingShelfItem, Series, Work, WorkSeries } from '../model/index.js'
import { BOOK_SORTS, SERIES_SORTS, booksJson, comicIndex, list, matches, pageOf, positionNumber, seriesJson, sortBy, words, type Book, type Index, type SeriesEntry } from './comic-server.js'

/**
 * Collections and read lists for comic reader apps, made from what this server already keeps.
 *
 * A collection there is a group of series: here it is one of the person's own shelves, shown as
 * the series that have a comic on it. A read list there is books in a set order: here it is a
 * story arc or a reading list, in its own order. Both hold only what the person may see, and a
 * shelf or arc with no comics in it for them isn't listed. Apps can read them, not change them:
 * shelves and arcs are edited in the app itself.
 */
export interface ComicCollection {
  id: string
  name: string
  series: SeriesEntry[]
  created: Date
  modified: Date
}

export interface ComicReadList {
  id: string
  name: string
  summary: string
  books: Book[]
  created: Date
  modified: Date
}

const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const day = (v: unknown) => new Date((v as Date | null) ?? 0)

export async function comicCollections(req: Request, index?: Index): Promise<ComicCollection[]> {
  index ??= await comicIndex(req)
  const userId = req.user!.get('id') as string
  const shelves = await ReadingShelf.findAll({ where: { userId }, order: [['name', 'ASC']] })
  if (!shelves.length) return []
  const manual = shelves.filter((s) => s.get('kind') !== 'smart').map((s) => s.get('id') as string)
  const onShelf = new Map<string, string[]>()
  if (manual.length) {
    for (const item of await ReadingShelfItem.findAll({ where: { shelfId: { [Op.in]: manual } }, attributes: ['shelfId', 'workId'], raw: true })) {
      const row = item as unknown as { shelfId: string; workId: string }
      onShelf.set(row.shelfId, [...(onShelf.get(row.shelfId) ?? []), row.workId])
    }
  }
  const access = await requestAccess(req)
  const out: ComicCollection[] = []
  for (const shelf of shelves) {
    const id = shelf.get('id') as string
    let workIds = onShelf.get(id) ?? []
    if (shelf.get('kind') === 'smart') {
      const rows = (await Work.findAll({ where: shelfQuery(shelf, userId, access).where, attributes: ['id'], raw: true })) as unknown as { id: string }[]
      workIds = rows.map((r) => r.id)
    }
    const series = new Map<string, SeriesEntry>()
    for (const workId of workIds) {
      const book = index.books.get(workId)
      if (book) series.set(book.seriesId, index.series.get(book.seriesId)!)
    }
    if (!series.size) continue
    const sorted = [...series.values()].sort((x, y) => natural.compare(x.name, y.name))
    out.push({ id, name: shelf.get('name') as string, series: sorted, created: day(shelf.get('createdAt')), modified: day(shelf.get('updatedAt') ?? shelf.get('createdAt')) })
  }
  return out
}

export async function comicReadLists(req: Request, index?: Index): Promise<ComicReadList[]> {
  index ??= await comicIndex(req)
  const arcs = await Series.findAll({ where: { kind: { [Op.in]: ['arc', 'reading-list'] } }, attributes: ['id', 'name', 'description', 'createdAt', 'updatedAt'], order: [['name', 'ASC']] })
  if (!arcs.length) return []
  const links = new Map<string, { book: Book; position: string | null }[]>()
  const arcIds = arcs.map((a) => a.get('id') as string)
  for (let i = 0; i < arcIds.length; i += 500) {
    for (const link of await WorkSeries.findAll({ where: { seriesId: { [Op.in]: arcIds.slice(i, i + 500) } }, attributes: ['seriesId', 'workId', 'position'], raw: true })) {
      const row = link as unknown as { seriesId: string; workId: string; position: string | null }
      const book = index.books.get(row.workId)
      if (book) links.set(row.seriesId, [...(links.get(row.seriesId) ?? []), { book, position: row.position }])
    }
  }
  const out: ComicReadList[] = []
  for (const arc of arcs) {
    const rows = links.get(arc.get('id') as string)
    if (!rows) continue
    rows.sort((x, y) => (positionNumber(x.position) ?? Infinity) - (positionNumber(y.position) ?? Infinity) || natural.compare(x.book.sortTitle, y.book.sortTitle) || x.book.id.localeCompare(y.book.id))
    out.push({
      id: arc.get('id') as string,
      name: arc.get('name') as string,
      summary: (arc.get('description') as string | null) ?? '',
      books: rows.map((r) => r.book),
      created: day(arc.get('createdAt')),
      modified: day(arc.get('updatedAt') ?? arc.get('createdAt'))
    })
  }
  return out
}

const collectionJson = (c: ComicCollection) => ({
  id: c.id,
  name: c.name,
  ordered: false,
  seriesIds: c.series.map((s) => s.id),
  createdDate: c.created.toISOString(),
  lastModifiedDate: c.modified.toISOString(),
  filtered: false
})

const readListJson = (l: ComicReadList) => ({
  id: l.id,
  name: l.name,
  summary: l.summary,
  ordered: true,
  bookIds: l.books.map((b) => b.id),
  createdDate: l.created.toISOString(),
  lastModifiedDate: l.modified.toISOString(),
  filtered: false
})

export function mountComicLists(r: Router, sendCover: (res: Response, workId: string) => Promise<void>) {
  const uid = (req: Request) => req.user!.get('id') as string
  const none = (res: Response) => void res.status(404).json({ error: 'Not found' })
  /** Narrows a list by the words searched for and the libraries asked for. */
  function wanted<T extends { name: string }>(req: Request, items: T[], libraryIds: (item: T) => string[]) {
    const terms = words(req.query.search)
    const libs = list(req.query.library_id)
    return items.filter((x) => (!terms.length || matches(x.name, terms)) && (!libs.length || libraryIds(x).some((id) => libs.includes(id))))
  }

  r.get(
    '/api/v1/collections',
    wrap(async (req, res) => {
      const found = wanted(req, await comicCollections(req), (c) => c.series.map((s) => s.libraryId))
      res.json(await pageOf(req, found, true, async (rows) => rows.map(collectionJson)))
    })
  )
  r.get(
    '/api/v1/collections/:id',
    wrap(async (req, res) => {
      const c = (await comicCollections(req)).find((x) => x.id === req.params.id)
      if (!c) return none(res)
      res.json(collectionJson(c))
    })
  )
  r.get(
    '/api/v1/collections/:id/series',
    wrap(async (req, res) => {
      const c = (await comicCollections(req)).find((x) => x.id === req.params.id)
      if (!c) return none(res)
      const found = wanted(req, c.series, (s) => [s.libraryId])
      const sorted = sortBy(req, found, SERIES_SORTS, 'metadata.titleSort')
      res.json(await pageOf(req, found, sorted, (rows) => seriesJson(rows, uid(req))))
    })
  )
  r.get(
    '/api/v1/collections/:id/thumbnail',
    wrap(async (req, res) => {
      const c = (await comicCollections(req)).find((x) => x.id === req.params.id)
      const cover = c?.series[0].books[0].id
      if (!cover || !(await canSeeWork(await requestAccess(req), cover))) return none(res)
      await sendCover(res, cover)
    })
  )
  r.get(
    '/api/v1/series/:id/collections',
    wrap(async (req, res) => {
      const index = await comicIndex(req)
      if (!index.series.has(String(req.params.id))) return none(res)
      res.json((await comicCollections(req, index)).filter((c) => c.series.some((s) => s.id === req.params.id)).map(collectionJson))
    })
  )

  r.get(
    '/api/v1/readlists',
    wrap(async (req, res) => {
      const found = wanted(req, await comicReadLists(req), (l) => l.books.map((b) => b.libraryId))
      res.json(await pageOf(req, found, true, async (rows) => rows.map(readListJson)))
    })
  )
  r.get(
    '/api/v1/readlists/:id',
    wrap(async (req, res) => {
      const l = (await comicReadLists(req)).find((x) => x.id === req.params.id)
      if (!l) return none(res)
      res.json(readListJson(l))
    })
  )
  r.get(
    '/api/v1/readlists/:id/books',
    wrap(async (req, res) => {
      const index = await comicIndex(req)
      const l = (await comicReadLists(req, index)).find((x) => x.id === req.params.id)
      if (!l) return none(res)
      const libs = list(req.query.library_id)
      const found = l.books.filter((b) => !libs.length || libs.includes(b.libraryId))
      // The list's own order, unless the app asks for another.
      const sorted = req.query.sort ? sortBy(req, found, BOOK_SORTS, 'metadata.title') : true
      res.json(await pageOf(req, found, sorted, (rows) => booksJson(rows, index, uid(req))))
    })
  )
  for (const [name, step] of [
    ['next', 1],
    ['previous', -1]
  ] as const) {
    r.get(
      `/api/v1/readlists/:id/books/:bookId/${name}`,
      wrap(async (req, res) => {
        const index = await comicIndex(req)
        const l = (await comicReadLists(req, index)).find((x) => x.id === req.params.id)
        const at = l ? l.books.findIndex((b) => b.id === req.params.bookId) : -1
        const other = at < 0 ? undefined : l!.books[at + step]
        if (!other || !(await canSeeWork(await requestAccess(req), other.id))) return none(res)
        res.json((await booksJson([other], index, uid(req)))[0])
      })
    )
  }
  r.get(
    '/api/v1/readlists/:id/thumbnail',
    wrap(async (req, res) => {
      const l = (await comicReadLists(req)).find((x) => x.id === req.params.id)
      const cover = l?.books[0].id
      if (!cover || !(await canSeeWork(await requestAccess(req), cover))) return none(res)
      await sendCover(res, cover)
    })
  )
  r.get(
    '/api/v1/books/:id/readlists',
    wrap(async (req, res) => {
      const index = await comicIndex(req)
      if (!index.books.has(String(req.params.id))) return none(res)
      res.json((await comicReadLists(req, index)).filter((l) => l.books.some((b) => b.id === req.params.id)).map(readListJson))
    })
  )
}
