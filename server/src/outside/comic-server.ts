import { existsSync } from 'node:fs'
import path from 'node:path'
import express, { type Request, type Response, type Router } from 'express'
import { Op } from 'sequelize'
import { canSeeWork, holdingAllowed, requestAccess, visibleWorks, type Access } from '../auth/access.js'
import { wrap } from '../api/util.js'
import { comicPage, comicPageCount } from '../comics/pages.js'
import { UUID } from '../ids.js'
import { sizedCover, workCover } from '../library/covers.js'
import { latestEvents, recordProgress } from '../library/progress.js'
import { APP_NAME } from '../meta.js'
import { Contributor, Edition, File, Holding, Library, Series, Work, WorkContributor, WorkSeries } from '../model/index.js'
import { outsideAuth } from './auth.js'
import { comicCollections, comicReadLists, mountComicLists } from './comic-lists.js'
import { perPerson } from './snapshot.js'

/**
 * The comic library in the shape comic reader apps made for another self-hosted comic server
 * already speak: libraries, series, books, pages one at a time, and read progress. A series here
 * is a series there; an issue or volume is a book; a comic in no series is a one-book series.
 * Everything is the signed-in person's own view: their libraries, age limit and hidden tags.
 */
export const COMIC_SERVER_VERSION = '1.21.2'

const PAGED = /\.(cbz|cbr|cb7|cbt|zip)$/i
const ONE = 'one-'
const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

export interface Book {
  id: string
  title: string
  sortTitle: string
  description: string
  created: Date
  modified: Date
  libraryId: string
  holdingId: string
  editionId: string
  pageCount: number | null
  releaseDate: string | null
  isbn: string | null
  language: string | null
  publisher: string | null
  ageRating: number | null
  seriesId: string
  /** Its number in the series, as written ("3", "3.5", "Annual 1"). */
  position: string | null
  /** Its place in the series, counted from 1. */
  number: number
}

export interface SeriesEntry {
  id: string
  name: string
  oneshot: boolean
  libraryId: string
  books: Book[]
  created: Date
  modified: Date
}

export interface Index {
  books: Map<string, Book>
  series: Map<string, SeriesEntry>
}

const chunks = <T>(list: T[], size = 500) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size))
export const positionNumber = (p: string | null) => {
  const n = parseFloat(p ?? '')
  return Number.isFinite(n) ? n : null
}

async function buildIndex(a: Access): Promise<Index> {
  const sequelize = Work.sequelize!
  const c = (n: string) => sequelize.getQueryInterface().quoteIdentifier(n)
  const libraries = a.libraryIds ? ` AND h.${c('libraryId')} IN (${a.libraryIds.map((id) => sequelize.escape(id)).join(', ') || 'NULL'})` : ''
  const hasComic = sequelize.literal(
    `${c('Work')}.${c('id')} IN (SELECT e.${c('workId')} FROM ${c('editions')} e JOIN ${c('holdings')} h ON h.${c('editionId')} = e.${c('id')} ` +
      `WHERE e.${c('format')} = 'comic' AND h.${c('kind')} = 'local'${libraries})`
  )
  const works = await Work.findAll({
    attributes: ['id', 'title', 'sortTitle', 'description', 'language', 'ageRating', 'createdAt', 'updatedAt'],
    where: { [Op.and]: [hasComic, visibleWorks(a)] },
    include: [
      { model: WorkSeries, as: 'seriesLinks', attributes: ['seriesId', 'position'] },
      {
        model: Edition,
        as: 'editions',
        attributes: ['id', 'pageCount', 'releaseDate', 'isbn', 'language', 'publisher'],
        where: { format: 'comic' },
        include: [{ model: Holding, as: 'holdings', attributes: ['id', 'libraryId', 'kind'], where: { kind: 'local' } }]
      }
    ]
  })
  const seriesIds = [...new Set(works.flatMap((w) => ((w.get('seriesLinks') as WorkSeries[]) ?? []).map((l) => l.get('seriesId') as string)))]
  const named = new Map<string, Series>()
  for (const part of chunks(seriesIds)) for (const s of await Series.findAll({ where: { id: { [Op.in]: part } }, attributes: ['id', 'name', 'kind', 'createdAt', 'updatedAt'] })) named.set(s.get('id') as string, s)

  const index: Index = { books: new Map(), series: new Map() }
  for (const w of works) {
    // The first copy in a library this person may use.
    let copy: { edition: Edition; holding: Holding } | undefined
    for (const e of (w.get('editions') as Edition[]) ?? []) {
      const h = ((e.get('holdings') as Holding[]) ?? []).find((x) => holdingAllowed(a, x.get('libraryId') as string | null) && x.get('libraryId'))
      if (h) {
        copy = { edition: e, holding: h }
        break
      }
    }
    if (!copy) continue
    const links = ((w.get('seriesLinks') as WorkSeries[]) ?? []).filter((l) => named.has(l.get('seriesId') as string))
    // A comic can also sit in story arcs and reading lists; its own series comes first.
    const link = links.find((l) => named.get(l.get('seriesId') as string)!.get('kind') === 'series') ?? links[0]
    const id = w.get('id') as string
    const book: Book = {
      id,
      title: w.get('title') as string,
      sortTitle: ((w.get('sortTitle') as string | null) ?? (w.get('title') as string)).toLowerCase(),
      description: (w.get('description') as string | null) ?? '',
      created: new Date(w.get('createdAt') as Date),
      modified: new Date((w.get('updatedAt') as Date | null) ?? (w.get('createdAt') as Date)),
      libraryId: copy.holding.get('libraryId') as string,
      holdingId: copy.holding.get('id') as string,
      editionId: copy.edition.get('id') as string,
      pageCount: (copy.edition.get('pageCount') as number | null) ?? null,
      releaseDate: /^\d{4}-\d{2}-\d{2}$/.test(String(copy.edition.get('releaseDate') ?? '')) ? (copy.edition.get('releaseDate') as string) : null,
      isbn: (copy.edition.get('isbn') as string | null) ?? null,
      language: (copy.edition.get('language') as string | null) ?? (w.get('language') as string | null) ?? null,
      publisher: (copy.edition.get('publisher') as string | null) ?? null,
      ageRating: (w.get('ageRating') as number | null) ?? null,
      seriesId: link ? (link.get('seriesId') as string) : ONE + id,
      position: link ? ((link.get('position') as string | null) ?? null) : null,
      number: 1
    }
    index.books.set(id, book)
    let entry = index.series.get(book.seriesId)
    if (!entry) {
      const s = link ? named.get(book.seriesId)! : null
      entry = { id: book.seriesId, name: s ? (s.get('name') as string) : book.title, oneshot: !s, libraryId: book.libraryId, books: [], created: book.created, modified: book.modified }
      index.series.set(entry.id, entry)
    }
    entry.books.push(book)
    if (book.created < entry.created) entry.created = book.created
    if (book.modified > entry.modified) entry.modified = book.modified
  }
  for (const s of index.series.values()) {
    s.books.sort((x, y) => (positionNumber(x.position) ?? Infinity) - (positionNumber(y.position) ?? Infinity) || natural.compare(x.sortTitle, y.sortTitle) || x.id.localeCompare(y.id))
    s.books.forEach((b, i) => (b.number = i + 1))
    s.libraryId = s.books[0].libraryId
  }
  return index
}

/** This person's comics, read at most every half minute. */
export const comicIndex = perPerson(buildIndex)

export function forgetComicIndexes() {
  comicIndex.clear()
}

type ReadState = 'UNREAD' | 'IN_PROGRESS' | 'READ'
interface Mark {
  fraction: number
  finished: boolean
  at: Date
  device: string | null
}

/** Where this person is in each copy they have opened. */
async function marks(userId: string, holdingIds?: string[]): Promise<Map<string, Mark>> {
  const out = new Map<string, Mark>()
  for (const e of await latestEvents(userId, holdingIds ? { holdingIds } : {})) {
    out.set(e.get('holdingId') as string, { fraction: e.get('fraction') as number, finished: !!e.get('finished'), at: new Date(e.get('at') as Date), device: (e.get('device') as string | null) ?? null })
  }
  return out
}

const stateOf = (m: Mark | undefined): ReadState => (!m || (!m.finished && m.fraction <= 0) ? 'UNREAD' : m.finished ? 'READ' : 'IN_PROGRESS')

const iso = (d: Date) => d.toISOString()

/** The file behind a book and how many pages it has. The count is kept once worked out. */
async function mediaOf(book: Book): Promise<{ file: File | null; pages: number }> {
  const files = await File.findAll({ where: { holdingId: book.holdingId }, order: [['trackIndex', 'ASC'], ['path', 'ASC']] })
  const file = files.find((f) => PAGED.test(f.get('path') as string)) ?? null
  if (!file) return { file: null, pages: 0 }
  if (book.pageCount != null) return { file, pages: book.pageCount }
  let pages = 0
  try {
    if (existsSync(file.get('path') as string)) pages = await comicPageCount(file.get('path') as string)
  } catch {
    // A damaged archive shows as a book with no pages rather than breaking the whole list.
  }
  if (pages) {
    book.pageCount = pages
    await Edition.update({ pageCount: pages }, { where: { id: book.editionId, pageCount: null } })
  }
  return { file, pages }
}

async function authorsOf(workIds: string[]) {
  const out = new Map<string, { name: string; role: string }[]>()
  for (const part of chunks(workIds)) {
    const rows = await WorkContributor.findAll({ where: { workId: { [Op.in]: part } }, include: [{ model: Contributor, as: 'contributor', attributes: ['name'] }], order: [['position', 'ASC']] })
    for (const r of rows) {
      const id = r.get('workId') as string
      const role = r.get('role') as string
      out.set(id, [...(out.get(id) ?? []), { name: (r.get('contributor') as Contributor).get('name') as string, role: role === 'author' ? 'writer' : role === 'artist' ? 'penciller' : role }])
    }
  }
  return out
}

export async function booksJson(books: Book[], index: Index, userId: string) {
  const [progress, authors] = await Promise.all([marks(userId, books.map((b) => b.holdingId)), authorsOf(books.map((b) => b.id))])
  const out = []
  for (const b of books) {
    const { file, pages } = await mediaOf(b)
    const series = index.series.get(b.seriesId)!
    const mark = progress.get(b.holdingId)
    const p = file ? (file.get('path') as string) : ''
    const size = Number(file?.get('size') ?? 0) || 0
    const number = b.position ?? String(b.number)
    out.push({
      id: b.id,
      seriesId: b.seriesId,
      seriesTitle: series.name,
      libraryId: b.libraryId,
      name: b.title,
      url: p ? path.basename(p) : '',
      number: b.number,
      created: iso(b.created),
      lastModified: iso(b.modified),
      fileLastModified: iso(new Date((file?.get('mtime') as Date | null) ?? b.modified)),
      sizeBytes: size,
      size: size >= 1_048_576 ? `${(size / 1_048_576).toFixed(1)} MiB` : `${Math.ceil(size / 1024)} KiB`,
      media: {
        status: file && pages ? 'READY' : 'ERROR',
        mediaType: /\.(cbr)$/i.test(p) ? 'application/x-rar-compressed; version=4' : /\.cb7$/i.test(p) ? 'application/x-7z-compressed' : 'application/zip',
        pagesCount: pages,
        comment: file && pages ? '' : 'No pages could be read from this file',
        mediaProfile: 'DIVINA',
        epubDivinaCompatible: false,
        epubIsKepub: false
      },
      metadata: {
        title: b.title,
        titleLock: false,
        summary: b.description,
        summaryLock: false,
        number,
        numberLock: false,
        numberSort: positionNumber(b.position) ?? b.number,
        numberSortLock: false,
        releaseDate: b.releaseDate,
        releaseDateLock: false,
        authors: authors.get(b.id) ?? [],
        authorsLock: false,
        tags: [],
        tagsLock: false,
        isbn: b.isbn ?? '',
        isbnLock: false,
        links: [],
        linksLock: false,
        notableEntities: [],
        notableEntitiesLock: false,
        created: iso(b.created),
        lastModified: iso(b.modified)
      },
      readProgress: mark && stateOf(mark) !== 'UNREAD'
        ? {
            page: mark.finished ? pages : Math.max(1, Math.min(pages, Math.round(mark.fraction * pages))),
            completed: mark.finished,
            readDate: iso(mark.at),
            created: iso(mark.at),
            lastModified: iso(mark.at),
            deviceId: '',
            deviceName: mark.device ?? ''
          }
        : null,
      deleted: false,
      fileHash: (file?.get('contentHash') as string | null) ?? '',
      oneshot: series.oneshot
    })
  }
  return out
}

export async function seriesJson(list: SeriesEntry[], userId: string) {
  const all = list.flatMap((s) => s.books)
  const [progress, authors] = await Promise.all([marks(userId, all.map((b) => b.holdingId)), authorsOf(list.map((s) => s.books[0].id))])
  return list.map((s) => {
    const states = s.books.map((b) => stateOf(progress.get(b.holdingId)))
    const first = s.books[0]
    const dates = s.books.map((b) => b.releaseDate).filter((d): d is string => !!d).sort()
    return {
      id: s.id,
      libraryId: s.libraryId,
      name: s.name,
      url: s.name,
      created: iso(s.created),
      lastModified: iso(s.modified),
      fileLastModified: iso(s.modified),
      booksCount: s.books.length,
      booksReadCount: states.filter((x) => x === 'READ').length,
      booksUnreadCount: states.filter((x) => x === 'UNREAD').length,
      booksInProgressCount: states.filter((x) => x === 'IN_PROGRESS').length,
      metadata: {
        status: 'ONGOING',
        statusLock: false,
        title: s.name,
        titleLock: false,
        titleSort: s.name,
        titleSortLock: false,
        summary: s.oneshot ? first.description : '',
        summaryLock: false,
        readingDirection: '',
        readingDirectionLock: false,
        publisher: first.publisher ?? '',
        publisherLock: false,
        ageRating: first.ageRating,
        ageRatingLock: false,
        language: first.language ?? '',
        languageLock: false,
        genres: [],
        genresLock: false,
        tags: [],
        tagsLock: false,
        totalBookCount: null,
        totalBookCountLock: false,
        sharingLabels: [],
        sharingLabelsLock: false,
        links: [],
        linksLock: false,
        alternateTitles: [],
        alternateTitlesLock: false,
        created: iso(s.created),
        lastModified: iso(s.modified)
      },
      booksMetadata: {
        authors: authors.get(first.id) ?? [],
        tags: [],
        releaseDate: dates[0] ?? null,
        summary: first.description,
        summaryNumber: first.description ? (first.position ?? '1') : '',
        notableEntities: [],
        created: iso(s.created),
        lastModified: iso(s.modified)
      },
      deleted: false,
      oneshot: s.oneshot
    }
  })
}

/** A list cut into pages the way these apps expect (page numbers from 0). */
export function paged<T>(req: Request, items: T[], sorted: boolean) {
  const unpaged = req.query.unpaged === 'true'
  const size = unpaged ? Math.max(items.length, 1) : Math.min(500, Math.max(1, Number.parseInt(String(req.query.size ?? '20'), 10) || 20))
  const number = unpaged ? 0 : Math.max(0, Number.parseInt(String(req.query.page ?? '0'), 10) || 0)
  const content = items.slice(number * size, number * size + size)
  const totalPages = Math.ceil(items.length / size)
  const sort = { sorted, unsorted: !sorted, empty: !sorted }
  return {
    content,
    pageable: { pageNumber: number, pageSize: size, offset: number * size, paged: !unpaged, unpaged, sort },
    totalElements: items.length,
    totalPages,
    last: number >= totalPages - 1,
    first: number === 0,
    number,
    size,
    numberOfElements: content.length,
    sort,
    empty: content.length === 0
  }
}

const emptyPage = (req: Request) => paged(req, [], false)

/** A page of a list where only the shown rows are turned into full answers. */
export async function pageOf<T, U>(req: Request, items: T[], sorted: boolean, fill: (rows: T[]) => Promise<U[]>) {
  const page = paged(req, items, sorted)
  return { ...page, content: await fill(page.content) }
}

interface Condition {
  allOf?: Condition[]
  anyOf?: Condition[]
  libraryId?: { operator?: string; value?: string }
  seriesId?: { operator?: string; value?: string }
  collectionId?: { operator?: string; value?: string }
  readListId?: { operator?: string; value?: string }
  readStatus?: { operator?: string; value?: string }
  oneShot?: { operator?: string }
  title?: { operator?: string; value?: string }
}

interface Facts {
  libraryId: string
  seriesId: string
  oneshot: boolean
  title: string
  /** A book has one state; a series has every state its books are in. */
  states: ReadState[]
  /** The collections or read lists it is in, by id. */
  lists: Set<string>
}

/** Whether a search condition holds. Conditions this server keeps nothing about (genres, tags) always hold. */
function holds(cond: Condition | undefined, f: Facts): boolean {
  if (!cond || typeof cond !== 'object') return true
  if (Array.isArray(cond.allOf)) return cond.allOf.every((x) => holds(x, f))
  if (Array.isArray(cond.anyOf)) return !cond.anyOf.length || cond.anyOf.some((x) => holds(x, f))
  const is = (op: { operator?: string } | undefined, yes: boolean) => (op?.operator?.toLowerCase().startsWith('isnot') ? !yes : yes)
  if (cond.libraryId) return is(cond.libraryId, f.libraryId === cond.libraryId.value)
  if (cond.seriesId) return is(cond.seriesId, f.seriesId === cond.seriesId.value)
  if (cond.collectionId) return is(cond.collectionId, f.lists.has(`c:${cond.collectionId.value}`))
  if (cond.readListId) return is(cond.readListId, f.lists.has(`r:${cond.readListId.value}`))
  if (cond.oneShot) return cond.oneShot.operator?.toLowerCase() === 'isfalse' ? !f.oneshot : f.oneshot
  if (cond.readStatus) {
    const want = String(cond.readStatus.value ?? '').toUpperCase() as ReadState
    // A series with a book or two read is in progress, as the apps' own filters expect.
    const state: ReadState = f.states.every((s) => s === 'READ') ? 'READ' : f.states.every((s) => s === 'UNREAD') ? 'UNREAD' : 'IN_PROGRESS'
    return is(cond.readStatus, state === want)
  }
  if (cond.title) {
    const value = String(cond.title.value ?? '').toLowerCase()
    const op = cond.title.operator?.toLowerCase() ?? 'contains'
    const t = f.title.toLowerCase()
    return op === 'is' ? t === value : op === 'isnot' ? t !== value : op === 'doesnotcontain' ? !t.includes(value) : op === 'beginswith' ? t.startsWith(value) : op === 'endswith' ? t.endsWith(value) : t.includes(value)
  }
  return true
}

export const words = (q: unknown) =>
  String(q ?? '')
    .toLowerCase()
    // Apps escape their search for the other server's query language; plain words are enough here.
    .replace(/\\(.)/g, '$1')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
export const matches = (title: string, terms: string[]) => terms.every((t) => title.toLowerCase().includes(t))
export const list = (v: unknown) => (typeof v === 'string' ? v.split(',').filter(Boolean) : Array.isArray(v) ? v.map(String) : [])

export function sortBy<T>(req: Request, items: T[], fields: Record<string, (x: T) => string | number>, fallback: string): boolean {
  const raw = list(req.query.sort)
  const [field, dir] = raw.length ? [raw[0], raw[1] ?? 'asc'] : [fallback, 'asc']
  if (field === 'random') {
    for (let i = items.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[items[i], items[j]] = [items[j], items[i]]
    }
    return true
  }
  const get = fields[field] ?? fields[fallback]
  const sign = dir.toLowerCase() === 'desc' ? -1 : 1
  items.sort((x, y) => {
    const p = get(x)
    const q = get(y)
    return sign * (typeof p === 'number' && typeof q === 'number' ? p - q : natural.compare(String(p), String(q)))
  })
  return true
}

export const SERIES_SORTS: Record<string, (s: SeriesEntry) => string | number> = {
  'metadata.titleSort': (s) => s.name,
  name: (s) => s.name,
  createdDate: (s) => s.created.getTime(),
  created: (s) => s.created.getTime(),
  lastModifiedDate: (s) => s.modified.getTime(),
  lastModified: (s) => s.modified.getTime(),
  booksCount: (s) => s.books.length
}
export const BOOK_SORTS: Record<string, (b: Book) => string | number> = {
  'metadata.title': (b) => b.sortTitle,
  name: (b) => b.sortTitle,
  'metadata.numberSort': (b) => positionNumber(b.position) ?? b.number,
  number: (b) => b.number,
  createdDate: (b) => b.created.getTime(),
  created: (b) => b.created.getTime(),
  lastModifiedDate: (b) => b.modified.getTime(),
  lastModified: (b) => b.modified.getTime(),
  'metadata.releaseDate': (b) => b.releaseDate ?? ''
}

export function comicServerRouter(): Router {
  const r = express.Router()
  const uid = (req: Request) => req.user!.get('id') as string
  const none = (res: Response) => void res.status(404).json({ error: 'Not found' })

  r.use(
    outsideAuth({
      api: 'comics',
      basic: true,
      // Searches are sent as POST but change nothing.
      readsOnly: (req) => req.method === 'POST' && /\/(series|books)\/list$/.test(req.path)
    })
  )
  r.use(express.json({ limit: '1mb' }))

  async function userJson(req: Request) {
    const a = await requestAccess(req)
    const role = req.user!.get('role') as string
    const roles = ['USER', 'PAGE_STREAMING', ...(a.canDownload ? ['FILE_DOWNLOAD'] : []), ...(role === 'admin' && !a.kidsMode ? ['ADMIN'] : [])]
    return {
      id: uid(req),
      // These apps show this as the account name; no address is kept or given out.
      email: req.user!.get('username'),
      roles,
      sharedAllLibraries: a.libraryIds === null,
      sharedLibrariesIds: a.libraryIds ?? [],
      labelsAllow: [],
      labelsExclude: a.hiddenTags,
      ageRestriction: a.maxAge == null ? null : { age: a.maxAge, restriction: 'ALLOW_ONLY' }
    }
  }
  r.get('/api/v1/users/me', wrap(async (req, res) => res.json(await userJson(req))))
  r.get('/api/v2/users/me', wrap(async (req, res) => res.json(await userJson(req))))
  r.get('/actuator/info', (_req, res) => void res.json({ build: { version: COMIC_SERVER_VERSION, name: APP_NAME } }))

  async function libraries(req: Request) {
    const a = await requestAccess(req)
    const rows = await Library.findAll({ where: { type: { [Op.in]: ['comics', 'manga'] } }, order: [['name', 'ASC']] })
    return rows
      .filter((l) => holdingAllowed(a, l.get('id') as string))
      .map((l) => ({
        id: l.get('id'),
        name: l.get('name'),
        // Folder paths stay on the server.
        root: '',
        importComicInfoBook: true,
        importComicInfoSeries: true,
        importComicInfoCollection: false,
        importComicInfoReadList: false,
        importComicInfoSeriesAppendVolume: false,
        importEpubBook: false,
        importEpubSeries: false,
        importMylarSeries: false,
        importLocalArtwork: true,
        importBarcodeIsbn: false,
        scanForceModifiedTime: false,
        scanInterval: 'DISABLED',
        scanOnStartup: false,
        scanCbx: true,
        scanPdf: false,
        scanEpub: false,
        scanDirectoryExclusions: [],
        repairExtensions: false,
        convertToCbz: false,
        emptyTrashAfterScan: false,
        seriesCover: 'FIRST',
        hashFiles: false,
        hashPages: false,
        hashKoreader: false,
        analyzeDimensions: false,
        oneshotsDirectory: '',
        unavailable: false
      }))
  }
  r.get('/api/v1/libraries', wrap(async (req, res) => res.json(await libraries(req))))
  r.get(
    '/api/v1/libraries/:id',
    wrap(async (req, res) => {
      const lib = (await libraries(req)).find((l) => l.id === req.params.id)
      if (!lib) return none(res)
      res.json(lib)
    })
  )

  // Series lists: the old query-string form and the newer search sent as JSON.
  async function seriesList(req: Request, res: Response, body?: { condition?: Condition; fullTextSearch?: string }) {
    const index = await comicIndex(req)
    const terms = words(body ? body.fullTextSearch : req.query.search)
    const libs = list(req.query.library_id)
    const wantStates = list(req.query.read_status).map((s) => s.toUpperCase())
    const needStates = !!wantStates.length || JSON.stringify(body?.condition ?? {}).includes('readStatus')
    const progress = needStates ? await marks(uid(req)) : new Map<string, Mark>()
    const condition = JSON.stringify(body?.condition ?? {})
    const inCollections = list(req.query.collection_id)
    const lists = new Map<string, Set<string>>()
    const put = (id: string, key: string) => void lists.set(id, (lists.get(id) ?? new Set()).add(key))
    if (inCollections.length || condition.includes('collectionId')) for (const c of await comicCollections(req, index)) for (const s of c.series) put(s.id, `c:${c.id}`)
    if (condition.includes('readListId')) for (const l of await comicReadLists(req, index)) for (const b of l.books) put(b.seriesId, `r:${l.id}`)
    const inNothing = new Set<string>()
    const found = [...index.series.values()].filter((s) => {
      if (terms.length && !matches(s.name, terms)) return false
      if (libs.length && !libs.includes(s.libraryId)) return false
      if (inCollections.length && !inCollections.some((id) => lists.get(s.id)?.has(`c:${id}`))) return false
      if (req.query.oneshot !== undefined && String(req.query.oneshot) !== String(s.oneshot)) return false
      if (!needStates && !body?.condition) return true
      const states = needStates ? s.books.map((b) => stateOf(progress.get(b.holdingId))) : []
      if (wantStates.length && !wantStates.some((w) => (w === 'IN_PROGRESS' ? states.some((x) => x !== 'UNREAD') && !states.every((x) => x === 'READ') : states.every((x) => x === w)))) return false
      return holds(body?.condition, { libraryId: s.libraryId, seriesId: s.id, oneshot: s.oneshot, title: s.name, states, lists: lists.get(s.id) ?? inNothing })
    })
    const sorted = sortBy(req, found, SERIES_SORTS, 'metadata.titleSort')
    res.json(await pageOf(req, found, sorted, (rows) => seriesJson(rows, uid(req))))
  }
  r.get('/api/v1/series', wrap((req, res) => seriesList(req, res)))
  r.post('/api/v1/series/list', wrap((req, res) => seriesList(req, res, (req.body ?? {}) as { condition?: Condition; fullTextSearch?: string })))
  for (const [name, field] of [
    ['latest', 'lastModifiedDate'],
    ['new', 'createdDate'],
    ['updated', 'lastModifiedDate']
  ]) {
    r.get(
      `/api/v1/series/${name}`,
      wrap(async (req, res) => {
        const index = await comicIndex(req)
        const libs = list(req.query.library_id)
        const found = [...index.series.values()].filter((s) => !libs.length || libs.includes(s.libraryId))
        found.sort((x, y) => SERIES_SORTS[field](y) as number - (SERIES_SORTS[field](x) as number))
        res.json(await pageOf(req, found, true, (rows) => seriesJson(rows, uid(req))))
      })
    )
  }
  r.get(
    '/api/v1/series/:id',
    wrap(async (req, res) => {
      const s = (await comicIndex(req)).series.get(String(req.params.id))
      if (!s) return none(res)
      res.json((await seriesJson([s], uid(req)))[0])
    })
  )
  r.get(
    '/api/v1/series/:id/books',
    wrap(async (req, res) => {
      const index = await comicIndex(req)
      const s = index.series.get(String(req.params.id))
      if (!s) return none(res)
      const books = s.books.slice()
      const sorted = sortBy(req, books, BOOK_SORTS, 'metadata.numberSort')
      res.json(await pageOf(req, books, sorted, (rows) => booksJson(rows, index, uid(req))))
    })
  )

  async function bookList(req: Request, res: Response, body?: { condition?: Condition; fullTextSearch?: string }) {
    const index = await comicIndex(req)
    const terms = words(body ? body.fullTextSearch : req.query.search)
    const libs = list(req.query.library_id)
    const wantStates = list(req.query.read_status).map((s) => s.toUpperCase())
    const needStates = !!wantStates.length || JSON.stringify(body?.condition ?? {}).includes('readStatus')
    const progress = needStates ? await marks(uid(req)) : new Map<string, Mark>()
    const condition = JSON.stringify(body?.condition ?? {})
    const inReadLists = list(req.query.read_list_id)
    const lists = new Map<string, Set<string>>()
    const put = (id: string, key: string) => void lists.set(id, (lists.get(id) ?? new Set()).add(key))
    if (inReadLists.length || condition.includes('readListId')) for (const l of await comicReadLists(req, index)) for (const b of l.books) put(b.id, `r:${l.id}`)
    if (condition.includes('collectionId')) for (const c of await comicCollections(req, index)) for (const s of c.series) for (const b of s.books) put(b.id, `c:${c.id}`)
    const inNothing = new Set<string>()
    const found = [...index.books.values()].filter((b) => {
      if (terms.length && !matches(`${index.series.get(b.seriesId)!.name} ${b.title}`, terms)) return false
      if (libs.length && !libs.includes(b.libraryId)) return false
      if (inReadLists.length && !inReadLists.some((id) => lists.get(b.id)?.has(`r:${id}`))) return false
      const state = needStates ? stateOf(progress.get(b.holdingId)) : 'UNREAD'
      if (wantStates.length && !wantStates.includes(state)) return false
      return holds(body?.condition, { libraryId: b.libraryId, seriesId: b.seriesId, oneshot: index.series.get(b.seriesId)!.oneshot, title: b.title, states: [state], lists: lists.get(b.id) ?? inNothing })
    })
    const sorted = sortBy(req, found, BOOK_SORTS, 'metadata.title')
    res.json(await pageOf(req, found, sorted, (rows) => booksJson(rows, index, uid(req))))
  }
  r.get('/api/v1/books', wrap((req, res) => bookList(req, res)))
  r.post('/api/v1/books/list', wrap((req, res) => bookList(req, res, (req.body ?? {}) as { condition?: Condition; fullTextSearch?: string })))
  r.get(
    '/api/v1/books/latest',
    wrap(async (req, res) => {
      const index = await comicIndex(req)
      const found = [...index.books.values()].sort((x, y) => y.created.getTime() - x.created.getTime())
      res.json(await pageOf(req, found, true, (rows) => booksJson(rows, index, uid(req))))
    })
  )
  // On deck: the next unread book of each series whose newest read book is finished.
  r.get(
    '/api/v1/books/ondeck',
    wrap(async (req, res) => {
      const index = await comicIndex(req)
      const progress = await marks(uid(req))
      const next: { book: Book; at: number }[] = []
      for (const s of index.series.values()) {
        const states = s.books.map((b) => stateOf(progress.get(b.holdingId)))
        if (states.includes('IN_PROGRESS')) continue
        const lastRead = states.lastIndexOf('READ')
        if (lastRead < 0 || lastRead === s.books.length - 1 || states[lastRead + 1] !== 'UNREAD') continue
        next.push({ book: s.books[lastRead + 1], at: progress.get(s.books[lastRead].holdingId)!.at.getTime() })
      }
      next.sort((x, y) => y.at - x.at)
      res.json(await pageOf(req, next.map((n) => n.book), true, (rows) => booksJson(rows, index, uid(req))))
    })
  )

  /** A book this person may open, checked afresh (the half-minute list is only for lists). */
  async function openBook(req: Request): Promise<{ book: Book; index: Index } | null> {
    const id = String(req.params.id)
    if (!UUID.test(id)) return null
    const index = await comicIndex(req)
    const book = index.books.get(id)
    if (!book || !(await canSeeWork(await requestAccess(req), id))) return null
    return { book, index }
  }

  r.get(
    '/api/v1/books/:id',
    wrap(async (req, res) => {
      const found = await openBook(req)
      if (!found) return none(res)
      res.json((await booksJson([found.book], found.index, uid(req)))[0])
    })
  )
  for (const [name, step] of [
    ['next', 1],
    ['previous', -1]
  ] as const) {
    r.get(
      `/api/v1/books/:id/${name}`,
      wrap(async (req, res) => {
        const found = await openBook(req)
        const other = found && found.index.series.get(found.book.seriesId)!.books[found.book.number - 1 + step]
        if (!found || !other) return none(res)
        res.json((await booksJson([other], found.index, uid(req)))[0])
      })
    )
  }

  r.get(
    '/api/v1/books/:id/pages',
    wrap(async (req, res) => {
      const found = await openBook(req)
      if (!found) return none(res)
      const { pages } = await mediaOf(found.book)
      res.json(Array.from({ length: pages }, (_, i) => ({ number: i + 1, fileName: `${String(i + 1).padStart(4, '0')}.jpg`, mediaType: 'image/jpeg', size: '', sizeBytes: 0 })))
    })
  )
  const sendPage = wrap(async (req, res) => {
    const found = await openBook(req)
    const n = Number.parseInt(String(req.params.page), 10)
    const file = found && Number.isInteger(n) && n >= 1 ? (await mediaOf(found.book)).file : null
    if (!file || !existsSync(file.get('path') as string)) return none(res)
    const page = await comicPage(file.get('path') as string, n - 1)
    if (!page) return none(res)
    res.setHeader('Cache-Control', 'private, max-age=3600')
    res.type(page.mime).send(Buffer.from(page.data.buffer, page.data.byteOffset, page.data.byteLength))
  })
  r.get('/api/v1/books/:id/pages/:page', sendPage)
  r.get('/api/v1/books/:id/pages/:page/thumbnail', sendPage)

  async function sendCover(res: Response, workId: string) {
    const cover = await workCover(workId)
    if (!cover) return none(res)
    const sized = await sizedCover(cover, 480)
    res.type(sized.type)
    res.sendFile(sized.path, { dotfiles: 'allow', headers: { 'Cache-Control': 'private, max-age=86400' } })
  }
  r.get(
    '/api/v1/books/:id/thumbnail',
    wrap(async (req, res) => {
      const found = await openBook(req)
      if (!found) return none(res)
      await sendCover(res, found.book.id)
    })
  )
  r.get(
    '/api/v1/series/:id/thumbnail',
    wrap(async (req, res) => {
      const s = (await comicIndex(req)).series.get(String(req.params.id))
      if (!s || !(await canSeeWork(await requestAccess(req), s.books[0].id))) return none(res)
      await sendCover(res, s.books[0].id)
    })
  )

  // The whole file is a download, which an account can have turned off; pages are reading.
  r.get(
    '/api/v1/books/:id/file',
    wrap(async (req, res) => {
      const found = await openBook(req)
      if (!found) return none(res)
      if (!(await requestAccess(req)).canDownload) return void res.status(403).json({ error: 'Downloads are turned off for this account' })
      const { file } = await mediaOf(found.book)
      if (!file || !existsSync(file.get('path') as string)) return none(res)
      res.attachment(path.basename(file.get('path') as string))
      res.sendFile(file.get('path') as string, { dotfiles: 'allow' })
    })
  )

  /** Saves a place the same way the web reader does, so either can pick up where the other stopped. */
  async function mark(req: Request, book: Book, page: number | null, completed: boolean) {
    const { pages } = await mediaOf(book)
    const at = completed ? pages : Math.max(0, Math.min(pages, page ?? 0))
    const finished = completed || (pages > 0 && at >= pages)
    await recordProgress({
      userId: uid(req),
      holdingId: book.holdingId,
      fraction: finished ? 1 : pages ? at / pages : 0,
      locator: `page:${Math.max(1, at)}`,
      finished,
      device: String(req.get('user-agent') ?? 'Comic app').slice(0, 120)
    })
  }
  r.patch(
    '/api/v1/books/:id/read-progress',
    wrap(async (req, res) => {
      const found = await openBook(req)
      if (!found) return none(res)
      const b = (req.body ?? {}) as { page?: unknown; completed?: unknown }
      const page = typeof b.page === 'number' && Number.isFinite(b.page) ? Math.round(b.page) : null
      if (page === null && b.completed !== true) return void res.status(400).json({ error: 'Send a page number, or completed: true' })
      await mark(req, found.book, page, b.completed === true)
      res.status(204).end()
    })
  )
  /** Marks books unread. The history of saved places is kept; a new place at the start is added. */
  async function forget(req: Request, books: Book[]) {
    const seen = await marks(uid(req), books.map((b) => b.holdingId))
    for (const b of books) {
      if (stateOf(seen.get(b.holdingId)) === 'UNREAD') continue
      await recordProgress({ userId: uid(req), holdingId: b.holdingId, fraction: 0, locator: 'page:1', finished: false, device: String(req.get('user-agent') ?? 'Comic app').slice(0, 120) })
    }
  }
  r.delete(
    '/api/v1/books/:id/read-progress',
    wrap(async (req, res) => {
      const found = await openBook(req)
      if (!found) return none(res)
      await forget(req, [found.book])
      res.status(204).end()
    })
  )
  r.post(
    '/api/v1/series/:id/read-progress',
    wrap(async (req, res) => {
      const s = (await comicIndex(req)).series.get(String(req.params.id))
      if (!s) return none(res)
      const done = await marks(uid(req), s.books.map((b) => b.holdingId))
      for (const b of s.books) if (!done.get(b.holdingId)?.finished) await mark(req, b, null, true)
      res.status(204).end()
    })
  )
  r.delete(
    '/api/v1/series/:id/read-progress',
    wrap(async (req, res) => {
      const s = (await comicIndex(req)).series.get(String(req.params.id))
      if (!s) return none(res)
      await forget(req, s.books)
      res.status(204).end()
    })
  )

  mountComicLists(r, sendCover)

  // Lists these apps ask for that this server keeps nothing for: empty, so their screens still load.
  for (const p of ['genres', 'tags', 'publishers', 'languages', 'age-ratings', 'sharing-labels', 'series/release-dates', 'authors', 'authors/names', 'authors/roles', 'tags/book', 'tags/series']) {
    r.get(`/api/v1/${p}`, (_req, res) => void res.json([]))
  }
  r.get('/api/v2/authors', (req, res) => void res.json(emptyPage(req)))

  r.use((_req, res) => none(res))
  return r
}
