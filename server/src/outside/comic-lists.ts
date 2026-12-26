import type { Request, Response, Router } from 'express'
import { Op, type Transaction } from 'sequelize'
import { canSeeWork, requestAccess } from '../auth/access.js'
import { shelfQuery } from '../api/shelves.js'
import { memberOnly, wrap } from '../api/util.js'
import { arcJson, createArc, removeArc, setArcWorks, updateArc } from '../comics/arcs.js'
import { ReadingShelf, ReadingShelfItem, Series, Work, WorkSeries } from '../model/index.js'
import { BOOK_SORTS, SERIES_SORTS, booksJson, comicIndex, list, matches, pageOf, positionNumber, seriesJson, sortBy, words, type Book, type Index, type SeriesEntry } from './comic-server.js'

/**
 * Collections and read lists for comic reader apps, made from what this server already keeps.
 *
 * A collection there is a group of series: here it is one of the person's own shelves, shown as
 * the series that have a comic on it. A read list there is books in a set order: here it is a
 * story arc or a reading list, in its own order. Both hold only what the person may see, and a
 * shelf or arc with no comics in it for them isn't listed.
 *
 * Apps can make, change and remove both, by the rules the app itself has: a person changes only
 * their own shelves, and members change story arcs, which everyone shares. A shelf's other books
 * are left alone, and a smart shelf is changed only by its rules, in the app.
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

async function takeOff(shelfId: string, workIds: string[], transaction: Transaction) {
  for (let i = 0; i < workIds.length; i += 500) await ReadingShelfItem.destroy({ where: { shelfId, workId: { [Op.in]: workIds.slice(i, i + 500) } }, transaction })
}

export function mountComicLists(r: Router, sendCover: (res: Response, workId: string) => Promise<void>) {
  const uid = (req: Request) => req.user!.get('id') as string
  const none = (res: Response) => void res.status(404).json({ error: 'Not found' })
  const bad = (message: string) => Object.assign(new Error(message), { name: 'BadInput' })
  const idsIn = (v: unknown, what: string): string[] | undefined => {
    if (v === undefined || v === null) return undefined
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw bad(`Send ${what} as a list of ids`)
    return [...new Set(v as string[])]
  }
  const nameIn = (v: unknown): string => {
    const name = typeof v === 'string' ? v.trim() : ''
    if (!name) throw bad('A name is needed')
    return name
  }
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

  /** The comics of the series asked for. A series the person can't see is refused, like one that doesn't exist. */
  const comicsOf = (index: Index, seriesIds: string[]) =>
    seriesIds.flatMap((id) => {
      const s = index.series.get(id)
      if (!s) throw bad("One of those series isn't in the library")
      return s.books.map((b) => b.id)
    })

  r.post(
    '/api/v1/collections',
    wrap(async (req, res) => {
      const body = (req.body ?? {}) as { name?: unknown; seriesIds?: unknown }
      const name = nameIn(body.name).slice(0, 120)
      const workIds = comicsOf(await comicIndex(req), idsIn(body.seriesIds, 'the series') ?? [])
      if (!workIds.length) throw bad('Choose at least one series')
      const shelf = await ReadingShelf.sequelize!.transaction(async (transaction) => {
        const made = await ReadingShelf.create({ userId: uid(req), name, kind: 'manual' }, { transaction })
        for (const workId of workIds) await ReadingShelfItem.create({ shelfId: made.get('id'), workId }, { transaction })
        return made
      })
      res.json(collectionJson((await comicCollections(req)).find((c) => c.id === shelf.get('id'))!))
    })
  )
  r.patch(
    '/api/v1/collections/:id',
    wrap(async (req, res) => {
      const index = await comicIndex(req)
      const now = (await comicCollections(req, index)).find((x) => x.id === req.params.id)
      if (!now) return none(res)
      const body = (req.body ?? {}) as { name?: unknown; seriesIds?: unknown }
      const shelf = (await ReadingShelf.findByPk(now.id))!
      const wantedIds = idsIn(body.seriesIds, 'the series')
      const had = new Set(now.series.map((s) => s.id))
      // A series that stays keeps just the issues that were on the shelf.
      const added = comicsOf(index, wantedIds?.filter((id) => !had.has(id)) ?? [])
      const removed = comicsOf(index, wantedIds ? [...had].filter((id) => !wantedIds.includes(id)) : [])
      if ((added.length || removed.length) && shelf.get('kind') === 'smart') throw bad('Books join a smart shelf by matching its rules')
      if (body.name !== undefined && body.name !== null) shelf.set('name', nameIn(body.name).slice(0, 120))
      await ReadingShelf.sequelize!.transaction(async (transaction) => {
        await shelf.save({ transaction })
        await takeOff(now.id, removed, transaction)
        for (const workId of added) await ReadingShelfItem.create({ shelfId: now.id, workId }, { transaction })
      })
      res.status(204).end()
    })
  )
  r.delete(
    '/api/v1/collections/:id',
    wrap(async (req, res) => {
      const index = await comicIndex(req)
      const c = (await comicCollections(req, index)).find((x) => x.id === req.params.id)
      if (!c) return none(res)
      const shelf = (await ReadingShelf.findByPk(c.id))!
      await ReadingShelf.sequelize!.transaction(async (transaction) => {
        // A shelf that also has other books stays, without its comics: the app only showed the comics.
        await takeOff(c.id, comicsOf(index, c.series.map((s) => s.id)), transaction)
        if (shelf.get('kind') !== 'smart' && (await ReadingShelfItem.count({ where: { shelfId: c.id }, transaction }))) return
        await ReadingShelfItem.destroy({ where: { shelfId: c.id }, transaction })
        await shelf.destroy({ transaction })
      })
      res.status(204).end()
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
  /** The read list, if this person may change it: a member, and nothing in it is hidden from them. */
  const editable = async (req: Request, res: Response): Promise<ComicReadList | null> => {
    const l = (await comicReadLists(req)).find((x) => x.id === req.params.id)
    if (!l || !(await Series.count({ where: { id: l.id, kind: 'arc' } }))) {
      none(res)
      return null
    }
    if ((await arcJson(l.id, await requestAccess(req))).canEdit) return l
    res.status(403).json({ error: 'Some issues in this list are unavailable to this account' })
    return null
  }
  r.post(
    '/api/v1/readlists',
    memberOnly,
    wrap(async (req, res) => {
      const body = (req.body ?? {}) as { name?: unknown; summary?: unknown; bookIds?: unknown }
      const name = nameIn(body.name)
      const index = await comicIndex(req)
      const bookIds = idsIn(body.bookIds, 'the books') ?? []
      if (!bookIds.length) throw bad('Choose at least one book')
      if (bookIds.some((id) => !index.books.has(id))) throw bad("One of those books isn't in the library")
      const arc = await createArc({ name, description: typeof body.summary === 'string' ? body.summary : undefined })
      await setArcWorks(arc.sequelize, arc.get('id') as string, bookIds, await requestAccess(req))
      res.json(readListJson((await comicReadLists(req, index)).find((l) => l.id === arc.get('id'))!))
    })
  )
  r.patch(
    '/api/v1/readlists/:id',
    memberOnly,
    wrap(async (req, res) => {
      const l = await editable(req, res)
      if (!l) return
      const body = (req.body ?? {}) as { name?: unknown; summary?: unknown; bookIds?: unknown }
      const index = await comicIndex(req)
      const bookIds = idsIn(body.bookIds, 'the books')
      if (bookIds && !bookIds.length) throw bad('Choose at least one book')
      if (bookIds?.some((id) => !index.books.has(id))) throw bad("One of those books isn't in the library")
      const arc = await updateArc(l.id, {
        name: body.name === undefined || body.name === null ? undefined : nameIn(body.name),
        description: typeof body.summary === 'string' ? body.summary : undefined
      })
      if (bookIds) {
        // Issues the server has no file for aren't shown to the app, so they stay, after the rest.
        const all = (await WorkSeries.findAll({ where: { seriesId: l.id }, attributes: ['workId'] })).map((x) => x.get('workId') as string)
        await setArcWorks(arc.sequelize, l.id, [...bookIds, ...all.filter((id) => !index.books.has(id))], await requestAccess(req))
      }
      res.status(204).end()
    })
  )
  r.delete(
    '/api/v1/readlists/:id',
    memberOnly,
    wrap(async (req, res) => {
      const l = await editable(req, res)
      if (!l) return
      await removeArc(Series.sequelize!, l.id)
      res.status(204).end()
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
