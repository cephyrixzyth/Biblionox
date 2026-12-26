import express, { type NextFunction, type Request, type Response, type Router } from 'express'
import { Op } from 'sequelize'
import { ACTIVE_DOWNLOAD, failDownload } from '../acquisition/engine.js'
import { calendarEntries } from '../acquisition/calendar.js'
import { liveSettings, saveConnection } from '../acquisition/connections.js'
import { createFollow } from '../acquisition/follow.js'
import { FOLLOWS_JOB, SEARCH_JOB } from '../acquisition/jobs.js'
import { createRequest } from '../acquisition/requests.js'
import { want } from '../acquisition/wanted.js'
import type { V2Services } from '../api/v2.js'
import { errorAnswer } from '../api/util.js'
import { canSeeWork, holdingAllowed, requestAccess, visibleWorks, type Access } from '../auth/access.js'
import { needLibrary, visibleDownloads, visibleWanted } from '../auth/listed.js'
import { WRITE_FILES_JOB, writesFiles } from '../jobs/metadata.js'
import { editBook, effectiveBook, type EditableField } from '../library/book-metadata.js'
import { sizedCover, workCover } from '../library/covers.js'
import { matchBook } from '../library/match.js'
import { providerOrder } from '../library/providers.js'
import { APP_NAME } from '../meta.js'
import {
  ClientConnection,
  Contributor,
  Download,
  Edition,
  Follow,
  Holding,
  IndexerConnection,
  Library,
  QualityProfile,
  Series,
  WantedItem,
  Work,
  WorkContributor,
  WorkSeries,
  type AcquireFormat
} from '../model/index.js'
import { outsideAuth } from './auth.js'
import { numberFor, numbersFor, targetOf } from './numbers.js'
import { perPerson } from './snapshot.js'

/**
 * The wanted list, downloads and catalogue in the shape dashboards, phone remotes, request apps
 * and indexer managers made for the "arr" family of book managers already speak. Each address
 * prefix acts as one manager for one format (ebooks, audiobooks or comics), the way people run
 * one such manager per format. Everything is the signed-in person's own view, and every change
 * follows the same rules as the app's own pages: members search and follow, anyone but a guest
 * can ask for a book (within their quota), and only admins touch indexers.
 */
export const MANAGER_VERSION = '0.4.18.2805'

/** Shown where one of these apps expects a hidden API key. */
const HIDDEN = '********'
const started = new Date()

interface BookRow {
  workId: string
  id: number
  title: string
  added: Date
  releaseDate: string | null
  pageCount: number | null
  /** Copies in this format that this person may use. */
  files: number
  /** On the wanted list in this format. */
  monitored: boolean
  authorId: string | null
  author: number
  authorName: string
  seriesTitle: string
}

interface AuthorRow {
  contributorId: string
  id: number
  name: string
  sortName: string
  books: BookRow[]
}

interface Catalogue {
  books: Map<number, BookRow>
  byWork: Map<string, BookRow>
  authors: Map<number, AuthorRow>
}

const chunks = <T>(list: T[], size = 500) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size))

/** One person's books in one format: what they have, and what is wanted. Read with a few plain queries, however big the library. */
async function buildCatalogue(a: Access, format: string): Promise<Catalogue> {
  const sequelize = Work.sequelize!
  const c = (n: string) => sequelize.getQueryInterface().quoteIdentifier(n)
  const inFormat = sequelize.literal(`${c('Work')}.${c('id')} IN (SELECT e.${c('workId')} FROM ${c('editions')} e WHERE e.${c('format')} = ${sequelize.escape(format)})`)
  type WorkLine = { id: string; title: string; createdAt: Date }
  const works = new Map<string, WorkLine>()
  for (const w of (await Work.findAll({ attributes: ['id', 'title', 'createdAt'], where: { [Op.and]: [inFormat, visibleWorks(a)] }, raw: true })) as unknown as WorkLine[]) works.set(w.id, w)

  // Wanted books may have no copy yet, so they are judged by the library they are meant for.
  const wantedRows = await visibleWanted(a, await WantedItem.findAll({ where: { format, status: { [Op.ne]: 'ignored' } } }))
  const wanted = new Map(wantedRows.map((w) => [w.get('workId') as string, w]))
  for (const part of chunks([...wanted.keys()].filter((id) => !works.has(id)))) {
    for (const w of (await Work.findAll({ attributes: ['id', 'title', 'createdAt'], where: { id: { [Op.in]: part } }, raw: true })) as unknown as WorkLine[]) works.set(w.id, w)
  }

  type EditionLine = { workId: string; releaseDate: string | null; pageCount: number | null; 'holdings.kind': string | null; 'holdings.libraryId': string | null }
  const editions = (await Edition.findAll({
    attributes: ['workId', 'releaseDate', 'pageCount'],
    where: { format },
    include: [{ model: Holding, as: 'holdings', attributes: ['kind', 'libraryId'], required: false }],
    raw: true
  })) as unknown as EditionLine[]
  const facts = new Map<string, { files: number; releaseDate: string | null; pageCount: number | null }>()
  for (const e of editions) {
    if (!works.has(e.workId)) continue
    const f = facts.get(e.workId) ?? { files: 0, releaseDate: null, pageCount: null }
    if (e['holdings.kind'] === 'local' && holdingAllowed(a, e['holdings.libraryId'])) f.files++
    if (e.releaseDate && (!f.releaseDate || e.releaseDate < f.releaseDate)) f.releaseDate = e.releaseDate
    f.pageCount ??= e.pageCount
    facts.set(e.workId, f)
  }

  type CreditLine = { workId: string; contributorId: string; position: number }
  const credits = (await WorkContributor.findAll({ attributes: ['workId', 'contributorId', 'position'], where: { role: { [Op.in]: ['author', 'writer'] } }, raw: true })) as unknown as CreditLine[]
  const firstAuthor = new Map<string, CreditLine>()
  for (const l of credits) if (works.has(l.workId) && (firstAuthor.get(l.workId)?.position ?? Infinity) > l.position) firstAuthor.set(l.workId, l)
  const people = new Map<string, { name: string; sortName: string | null }>()
  for (const part of chunks([...new Set([...firstAuthor.values()].map((l) => l.contributorId))])) {
    for (const p of (await Contributor.findAll({ attributes: ['id', 'name', 'sortName'], where: { id: { [Op.in]: part } }, raw: true })) as unknown as { id: string; name: string; sortName: string | null }[]) people.set(p.id, p)
  }

  type SeriesLine = { workId: string; 'series.name': string }
  const seriesOf = new Map<string, string>()
  const links = (await WorkSeries.findAll({ attributes: ['workId'], include: [{ model: Series, as: 'series', attributes: ['name'] }], raw: true })) as unknown as SeriesLine[]
  for (const l of links) if (works.has(l.workId) && !seriesOf.has(l.workId)) seriesOf.set(l.workId, l['series.name'])

  const [bookNumbers, authorNumbers] = await Promise.all([numbersFor('book', [...works.keys()]), numbersFor('author', [...people.keys()])])
  const out: Catalogue = { books: new Map(), byWork: new Map(), authors: new Map() }
  for (const w of works.values()) {
    const credit = firstAuthor.get(w.id)
    const person = credit ? people.get(credit.contributorId) : undefined
    const f = facts.get(w.id)
    const releaseDate = f?.releaseDate ?? (wanted.get(w.id)?.get('releaseDate') as string | null | undefined) ?? null
    const row: BookRow = {
      workId: w.id,
      id: bookNumbers.get(w.id)!,
      title: w.title,
      added: new Date(w.createdAt),
      releaseDate,
      pageCount: f?.pageCount ?? null,
      files: f?.files ?? 0,
      monitored: wanted.has(w.id),
      authorId: person ? credit!.contributorId : null,
      author: person ? authorNumbers.get(credit!.contributorId)! : 0,
      authorName: person?.name ?? '',
      seriesTitle: seriesOf.get(w.id) ?? ''
    }
    out.books.set(row.id, row)
    out.byWork.set(row.workId, row)
    if (!person) continue
    let author = out.authors.get(row.author)
    if (!author) {
      author = { contributorId: credit!.contributorId, id: row.author, name: person.name, sortName: person.sortName ?? person.name, books: [] }
      out.authors.set(author.id, author)
    }
    author.books.push(row)
  }
  return out
}

const catalogueOf = perPerson(buildCatalogue)

export function forgetManagerCatalogues() {
  catalogueOf.clear()
}

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : undefined)
const day = (d: string | null) => (d && /^\d{4}(-\d{2}(-\d{2})?)?$/.test(d) ? new Date(`${d.length === 4 ? `${d}-01-01` : d.length === 7 ? `${d}-01` : d}T00:00:00Z`).toISOString() : undefined)
const ratings = { votes: 0, value: 0, popularity: 0 }

function authorJson(a: AuthorRow, followed: Set<string>) {
  const have = a.books.filter((b) => b.files > 0).length
  const total = a.books.length
  return {
    id: a.id,
    authorMetadataId: a.id,
    status: 'continuing',
    ended: false,
    authorName: a.name,
    authorNameLastFirst: a.sortName,
    foreignAuthorId: a.contributorId,
    titleSlug: a.contributorId,
    overview: '',
    links: [],
    images: [],
    path: `/${a.name}`,
    qualityProfileId: 1,
    metadataProfileId: 1,
    monitored: followed.has(a.name.toLowerCase()),
    monitorNewItems: 'all',
    genres: [],
    cleanName: a.name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ''),
    sortName: a.sortName.toLowerCase(),
    sortNameLastFirst: a.sortName.toLowerCase(),
    tags: [],
    added: iso(a.books.reduce((min, b) => (b.added < min ? b.added : min), a.books[0].added)),
    ratings,
    statistics: { bookFileCount: a.books.reduce((n, b) => n + b.files, 0), bookCount: total, availableBookCount: have, totalBookCount: total, sizeOnDisk: 0, percentOfBooks: total ? (have / total) * 100 : 0 }
  }
}

function bookJson(base: string, b: BookRow, author?: ReturnType<typeof authorJson>) {
  return {
    id: b.id,
    title: b.title,
    authorTitle: `${b.authorName} ${b.title}`.trim().toLowerCase(),
    seriesTitle: b.seriesTitle,
    disambiguation: '',
    overview: '',
    authorId: b.author,
    foreignBookId: b.workId,
    foreignEditionId: b.workId,
    titleSlug: b.workId,
    monitored: b.monitored,
    anyEditionOk: true,
    ratings,
    releaseDate: day(b.releaseDate),
    pageCount: b.pageCount ?? 0,
    genres: [],
    author: author ?? (b.author ? { id: b.author, authorName: b.authorName, foreignAuthorId: b.authorId, titleSlug: b.authorId, monitored: false, qualityProfileId: 1, metadataProfileId: 1 } : undefined),
    images: [{ url: `${base}/api/v1/mediacover/book/${b.id}/cover.jpg`, coverType: 'cover', extension: '.jpg' }],
    links: [],
    statistics: { bookFileCount: b.files, bookCount: 1, totalBookCount: 1, sizeOnDisk: 0, percentOfBooks: b.files ? 100 : 0 },
    added: iso(b.added),
    grabbed: false
  }
}

/** A list cut into pages the way these apps ask for them (pages counted from 1). */
function paged<T>(req: Request, records: T[], sortKey: string) {
  const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1)
  const pageSize = Math.min(1000, Math.max(1, Number.parseInt(String(req.query.pageSize ?? '10'), 10) || 10))
  return { page, pageSize, sortKey: typeof req.query.sortKey === 'string' ? req.query.sortKey : sortKey, sortDirection: req.query.sortDirection === 'descending' ? 'descending' : 'ascending', totalRecords: records.length, records: records.slice((page - 1) * pageSize, page * pageSize) }
}

const TORZNAB = 'builtin.torznab'
const NEWZNAB = 'builtin.newznab'
const numbersIn = (v: unknown) =>
  String(v ?? '')
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0)

/** The fields an indexer manager fills in, with this connection's values (or the defaults for a new one). */
function indexerFields(torrent: boolean, settings: Record<string, unknown> = {}) {
  const categories = [...new Set([...numbersIn(settings.ebookCategories ?? '7000,7020'), ...numbersIn(settings.audiobookCategories ?? '3030'), ...numbersIn(settings.comicCategories ?? '7030')])]
  const extra = (settings.manager ?? {}) as Record<string, unknown>
  return [
    { order: 0, name: 'baseUrl', label: 'URL', value: settings.url ? `${String(settings.url).replace(/\/+$/, '')}/` : '', type: 'textbox', advanced: false },
    { order: 1, name: 'apiPath', label: 'API Path', value: settings.apiPath ?? '/api', type: 'textbox', advanced: true },
    { order: 2, name: 'apiKey', label: 'API Key', value: settings.apiKey ? HIDDEN : '', type: 'textbox', privacy: 'apiKey', advanced: false },
    { order: 3, name: 'categories', label: 'Categories', value: categories, type: 'select', advanced: false },
    ...(torrent
      ? [
          { order: 4, name: 'minimumSeeders', label: 'Minimum Seeders', value: extra.minimumSeeders ?? 1, type: 'number', advanced: true },
          { order: 5, name: 'seedCriteria.seedRatio', label: 'Seed Ratio', value: extra['seedCriteria.seedRatio'] ?? null, type: 'textbox', advanced: false },
          { order: 6, name: 'seedCriteria.seedTime', label: 'Seed Time', value: extra['seedCriteria.seedTime'] ?? null, type: 'number', advanced: true }
        ]
      : [])
  ]
}

async function indexerJson(c: IndexerConnection | null, torrent: boolean) {
  const settings = (c?.get('settings') as Record<string, unknown> | undefined) ?? {}
  const on = c ? !!c.get('enabled') : true
  return {
    id: c ? await numberFor('indexer', c.get('id') as string) : 0,
    name: c ? (c.get('name') as string) : '',
    implementationName: torrent ? 'Torznab' : 'Newznab',
    implementation: torrent ? 'Torznab' : 'Newznab',
    configContract: torrent ? 'TorznabSettings' : 'NewznabSettings',
    infoLink: '',
    protocol: torrent ? 'torrent' : 'usenet',
    supportsRss: true,
    supportsSearch: true,
    enableRss: c ? on && c.get('rss') !== false : true,
    enableAutomaticSearch: on,
    enableInteractiveSearch: on,
    priority: c ? (c.get('priority') as number) : 25,
    downloadClientId: 0,
    tags: [],
    fields: indexerFields(torrent, settings)
  }
}

/** Turns what an indexer manager sends into an indexer connection. */
function indexerInput(body: Record<string, unknown>, torrent: boolean) {
  const fields = new Map<string, unknown>()
  for (const f of Array.isArray(body.fields) ? (body.fields as { name?: unknown; value?: unknown }[]) : []) if (typeof f?.name === 'string') fields.set(f.name, f.value)
  const url = String(fields.get('baseUrl') ?? '').replace(/\/+$/, '')
  if (!/^https?:\/\//.test(url)) throw Object.assign(new Error('The indexer address must start with http:// or https://'), { status: 400 })
  const cats = Array.isArray(fields.get('categories')) ? (fields.get('categories') as unknown[]).map(Number).filter((n) => Number.isInteger(n)) : []
  const group = (test: (n: number) => boolean) => cats.filter(test).join(',')
  const ebook = group((n) => n >= 7000 && n < 8000 && n !== 7030)
  const audiobook = group((n) => n === 3030 || n === 3000)
  const comic = group((n) => n === 7030)
  const kinds = [ebook && 'ebook', audiobook && 'audiobook', comic && 'comic'].filter(Boolean) as AcquireFormat[]
  const settings: Record<string, unknown> = { url, apiPath: String(fields.get('apiPath') || '/api'), ebookCategories: ebook, audiobookCategories: audiobook, comicCategories: comic }
  const key = fields.get('apiKey')
  // The hidden placeholder, or nothing, means "as it was".
  if (typeof key === 'string' && key && key !== HIDDEN) settings.apiKey = key
  const manager: Record<string, unknown> = {}
  for (const k of ['minimumSeeders', 'seedCriteria.seedRatio', 'seedCriteria.seedTime']) if (fields.get(k) != null) manager[k] = fields.get(k)
  const on = body.enableAutomaticSearch !== false || body.enableInteractiveSearch !== false || body.enableRss !== false
  return {
    name: String(body.name ?? '').trim() || (torrent ? 'Torznab' : 'Newznab'),
    pluginId: torrent ? TORZNAB : NEWZNAB,
    settings,
    manager,
    enabled: on,
    rss: body.enableRss !== false,
    priority: Number.isInteger(body.priority) ? (body.priority as number) : 25,
    kinds: kinds.length ? kinds : undefined
  }
}

export function bookManagerRouter(format: AcquireFormat, services: V2Services): Router {
  const r = express.Router()
  const uid = (req: Request) => req.user!.get('id') as string
  const fail = (res: Response, status: number, message: string) => void res.status(status).json({ message })
  const none = (res: Response) => fail(res, 404, 'Not Found')
  const catalogue = (req: Request) => catalogueOf(req, format)
  const base = (req: Request) => req.baseUrl
  // Errors in the shape these apps show: { message }.
  const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response) => {
    fn(req, res).catch((err) => {
      const answer = errorAnswer(err)
      if (answer.internal) console.error(`${req.method} ${req.originalUrl.split('?')[0]} failed`, err)
      if (!res.headersSent) fail(res, answer.status, answer.message)
    })
  }
  const role = (...roles: string[]) => (req: Request, res: Response, next: NextFunction) => {
    if (!roles.includes(req.user!.get('role') as string)) return fail(res, 403, roles.length === 1 ? 'Admins only' : 'Not allowed for this account')
    if (req.user!.get('kidsMode')) return fail(res, 403, 'Turn off kids mode first')
    next()
  }
  const admin = role('admin')
  const member = role('admin', 'user')

  r.use(outsideAuth({ api: 'managers', queryKey: 'apikey', refuse: fail }))
  r.use(express.json({ limit: '1mb' }))

  // Numbered rows only: "lookup", "schema" and the like are addresses of their own.
  r.param('id', (_req, _res, next, value) => (/^\d+$/.test(String(value)) ? next() : next('route')))

  r.get('/api', (_req, res) => void res.json({ current: 'v1', deprecated: [] }))
  r.get('/api/v1/system/status', (req, res) => {
    res.json({
      appName: APP_NAME,
      instanceName: `${APP_NAME} (${format}s)`,
      version: MANAGER_VERSION,
      startTime: started.toISOString(),
      isProduction: true,
      isAdmin: req.user!.get('role') === 'admin',
      authentication: 'forms',
      urlBase: base(req),
      branch: 'main'
    })
  })
  r.get('/api/v1/health', (_req, res) => void res.json([]))
  r.get('/api/v1/diskspace', (_req, res) => void res.json([]))
  r.get('/api/v1/tag', (_req, res) => void res.json([]))
  r.get('/api/v1/metadataprofile', (_req, res) => void res.json([{ id: 1, name: 'Standard' }]))

  /** Download profiles for this format, or one stand-in when none are set up. */
  async function profiles() {
    const rows = await QualityProfile.findAll({ where: { kind: format }, order: [['isDefault', 'DESC'], ['name', 'ASC']] })
    if (!rows.length) return [{ id: 1, name: 'Default', upgradeAllowed: false, cutoff: 0, items: [] }]
    const numbers = await numbersFor('profile', rows.map((p) => p.get('id') as string))
    return rows.map((p) => ({ id: numbers.get(p.get('id') as string)!, name: p.get('name') as string, upgradeAllowed: false, cutoff: 0, items: [] }))
  }
  r.get('/api/v1/qualityprofile', wrap(async (_req, res) => res.json(await profiles())))

  /** Libraries stand in for root folders. Real folder paths stay on the server. */
  async function rootFolders(req: Request) {
    const a = await requestAccess(req)
    const types = format === 'comic' ? ['comics', 'manga'] : format === 'audiobook' ? ['audiobooks', 'books'] : ['books']
    const libs = (await Library.findAll({ where: { type: { [Op.in]: types } }, order: [['name', 'ASC']] })).filter((l) => holdingAllowed(a, l.get('id') as string))
    const numbers = await numbersFor('library', libs.map((l) => l.get('id') as string))
    return libs.map((l) => ({ id: numbers.get(l.get('id') as string)!, libraryId: l.get('id') as string, name: l.get('name') as string, path: `/${l.get('name')}`, accessible: true, freeSpace: 0, totalSpace: 0, defaultMetadataProfileId: 1, defaultQualityProfileId: 1, defaultMonitorOption: 'all', defaultNewItemMonitorOption: 'all', defaultTags: [], isCalibreLibrary: false }))
  }
  r.get('/api/v1/rootfolder', wrap(async (req, res) => res.json((await rootFolders(req)).map((f) => ({ ...f, libraryId: undefined })))))
  const libraryFor = async (req: Request, rootFolderPath: unknown) => (await rootFolders(req)).find((f) => f.path === String(rootFolderPath ?? '').replace(/\/+$/, ''))?.libraryId ?? null

  const followedAuthors = async () => new Set((await Follow.findAll({ where: { kind: 'author' }, attributes: ['name'] })).map((f) => (f.get('name') as string).toLowerCase()))

  r.get(
    '/api/v1/author',
    wrap(async (req, res) => {
      const followed = await followedAuthors()
      res.json([...(await catalogue(req)).authors.values()].sort((x, y) => x.sortName.localeCompare(y.sortName)).map((a) => authorJson(a, followed)))
    })
  )
  r.get(
    '/api/v1/author/:id',
    wrap(async (req, res) => {
      const a = (await catalogue(req)).authors.get(Number(req.params.id))
      if (!a) return none(res)
      res.json(authorJson(a, await followedAuthors()))
    })
  )
  r.get(
    '/api/v1/book',
    wrap(async (req, res) => {
      const cat = await catalogue(req)
      let rows = [...cat.books.values()]
      if (req.query.authorId !== undefined) rows = rows.filter((b) => b.author === Number(req.query.authorId))
      if (typeof req.query.bookIds === 'string') {
        const want = new Set(req.query.bookIds.split(',').map(Number))
        rows = rows.filter((b) => want.has(b.id))
      }
      if (typeof req.query.titleSlug === 'string') rows = rows.filter((b) => b.workId === req.query.titleSlug)
      rows.sort((x, y) => x.title.localeCompare(y.title))
      res.json(rows.map((b) => bookJson(base(req), b)))
    })
  )
  r.get(
    '/api/v1/book/:id',
    wrap(async (req, res) => {
      const cat = await catalogue(req)
      const b = cat.books.get(Number(req.params.id))
      if (!b) return none(res)
      const author = b.author ? cat.authors.get(b.author) : undefined
      res.json({ ...bookJson(base(req), b, author && authorJson(author, await followedAuthors())), ...(await details(b)) })
    })
  )
  r.get(
    '/api/v1/mediacover/book/:id/:file',
    wrap(async (req, res) => {
      const b = (await catalogue(req)).books.get(Number(req.params.id))
      // Checked afresh: the half-minute list is only for lists.
      const cover = b && (await canSeeWork(await requestAccess(req), b.workId)) ? await workCover(b.workId) : null
      if (!cover) return none(res)
      const sized = await sizedCover(cover, 480)
      res.type(sized.type)
      res.sendFile(sized.path, { dotfiles: 'allow', headers: { 'Cache-Control': 'private, max-age=86400' } })
    })
  )

  // Looking a book up in the metadata sources, to ask for it.
  async function lookup(req: Request) {
    const term = String(req.query.term ?? '').trim()
    if (!term || !services.plugins) return []
    const isbn = /^(isbn:)?[0-9Xx-]{10,17}$/i.test(term) ? term.replace(/^isbn:/i, '').replace(/-/g, '') : undefined
    const kind = format === 'ebook' ? 'book' : format
    const found = await matchBook(services.plugins, isbn ? { isbn, kind } : { title: term, kind }, providerOrder())
    const cat = await catalogue(req)
    return found.candidates.slice(0, 20).map((c) => {
      const mine = [...cat.books.values()].find((b) => b.title.toLowerCase() === c.title.toLowerCase() && (!c.authors?.length || c.authors.some((n) => n.toLowerCase() === b.authorName.toLowerCase())))
      const authorName = c.authors?.[0] ?? ''
      return {
        id: mine?.id ?? 0,
        title: c.title,
        authorTitle: `${authorName} ${c.title}`.trim().toLowerCase(),
        seriesTitle: c.series?.[0]?.name ?? '',
        overview: c.description ?? '',
        authorId: mine?.author ?? 0,
        foreignBookId: c.isbn ? `isbn:${c.isbn}` : `title:${c.title}`,
        foreignEditionId: c.isbn ? `isbn:${c.isbn}` : `title:${c.title}`,
        titleSlug: c.isbn ?? c.title,
        monitored: mine?.monitored ?? false,
        anyEditionOk: true,
        ratings,
        releaseDate: day(c.publishedDate ?? null),
        pageCount: c.pageCount ?? 0,
        genres: c.subjects ?? [],
        author: { id: mine?.author ?? 0, authorName, foreignAuthorId: `name:${authorName}`, titleSlug: authorName, monitored: false, qualityProfileId: 1, metadataProfileId: 1 },
        images: c.coverUrl ? [{ url: c.coverUrl, remoteUrl: c.coverUrl, coverType: 'cover', extension: '.jpg' }] : [],
        remoteCover: c.coverUrl,
        links: [],
        editions: [{ id: 0, bookId: mine?.id ?? 0, foreignEditionId: c.isbn ? `isbn:${c.isbn}` : `title:${c.title}`, title: c.title, isbn13: c.isbn ?? '', asin: c.asin ?? '', language: c.language ?? '', publisher: c.publisher ?? '', pageCount: c.pageCount ?? 0, releaseDate: day(c.publishedDate ?? null), isEbook: format === 'ebook', monitored: true, manualAdd: false }],
        statistics: { bookFileCount: mine?.files ?? 0, bookCount: 1, totalBookCount: 1, sizeOnDisk: 0, percentOfBooks: mine?.files ? 100 : 0 },
        grabbed: false
      }
    })
  }
  r.get('/api/v1/book/lookup', wrap(async (req, res) => res.json(await lookup(req))))
  r.get('/api/v1/search', wrap(async (req, res) => res.json((await lookup(req)).map((book, i) => ({ id: i + 1, foreignId: book.foreignBookId, book })))))
  r.get(
    '/api/v1/author/lookup',
    wrap(async (req, res) => {
      const seen = new Set<string>()
      const out = []
      for (const b of await lookup(req)) {
        const name = b.author.authorName
        if (!name || seen.has(name.toLowerCase())) continue
        seen.add(name.toLowerCase())
        out.push({ ...b.author, status: 'continuing', ended: false, overview: '', links: [], images: [], genres: [], tags: [], ratings, sortName: name.toLowerCase(), cleanName: name.toLowerCase() })
      }
      res.json(out)
    })
  )

  // Adding a book is asking for it: the same quota, approval and notices as the Requests page.
  r.post(
    '/api/v1/book',
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { title?: unknown; foreignBookId?: unknown; author?: { authorName?: unknown; rootFolderPath?: unknown }; editions?: { isbn13?: unknown }[] }
      const fromId = /^isbn:(.+)$/.exec(String(b.foreignBookId ?? ''))?.[1]
      const isbn = String(b.editions?.find((e) => e?.isbn13)?.isbn13 ?? fromId ?? '') || undefined
      const title = String(b.title ?? '').trim()
      if (!title) return fail(res, 400, 'A title is needed')
      needLibrary(await requestAccess(req), await libraryFor(req, b.author?.rootFolderPath))
      const { request, searchWantedId } = await createRequest(Work.sequelize!, services.plugins, req.user!, { title, author: typeof b.author?.authorName === 'string' ? b.author.authorName : undefined, isbn, format })
      if (searchWantedId && services.queue) await services.queue.enqueue(SEARCH_JOB, { wantedId: searchWantedId })
      catalogueOf.clear()
      const workId = request.get('workId') as string | null
      const row = workId ? (await catalogue(req)).byWork.get(workId) : undefined
      // A request still waiting for an admin has no book yet.
      res.status(201).json(row ? bookJson(base(req), row) : { id: await numberFor('request', request.get('id') as string), title, monitored: false, foreignBookId: String(b.foreignBookId ?? ''), authorId: 0, statistics: { bookFileCount: 0, bookCount: 1, totalBookCount: 1, sizeOnDisk: 0, percentOfBooks: 0 }, images: [], links: [], genres: [], ratings, grabbed: false })
    })
  )
  // Adding an author follows them.
  r.post(
    '/api/v1/author',
    member,
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { authorName?: unknown; rootFolderPath?: unknown }
      const name = String(b.authorName ?? '').trim()
      if (!name) return fail(res, 400, 'An author name is needed')
      const libraryId = await libraryFor(req, b.rootFolderPath)
      needLibrary(await requestAccess(req), libraryId)
      const follow = await createFollow({ kind: 'author', name, formats: [format], libraryId, createdBy: uid(req) })
      if (services.queue) await services.queue.enqueue(FOLLOWS_JOB, { followId: follow.get('id') })
      const known = [...(await catalogue(req)).authors.values()].find((a) => a.name.toLowerCase() === name.toLowerCase())
      res.status(201).json(known ? authorJson(known, new Set([name.toLowerCase()])) : { id: await numberFor('follow', follow.get('id') as string), authorName: name, foreignAuthorId: `name:${name}`, monitored: true, qualityProfileId: 1, metadataProfileId: 1, path: `/${name}`, images: [], links: [], genres: [], tags: [], ratings, statistics: { bookFileCount: 0, bookCount: 0, availableBookCount: 0, totalBookCount: 0, sizeOnDisk: 0, percentOfBooks: 0 } })
    })
  )

  /** Puts a book on the wanted list in this format, or takes it off. Files are never touched. */
  async function setMonitored(req: Request, row: BookRow, monitored: boolean) {
    if (monitored) await want({ workId: row.workId, format })
    else await WantedItem.update({ status: 'ignored' }, { where: { workId: row.workId, format, status: { [Op.in]: ['wanted', 'upcoming'] } } })
    row.monitored = monitored
  }
  r.put(
    '/api/v1/book/monitor',
    member,
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { bookIds?: unknown; monitored?: unknown }
      const cat = await catalogue(req)
      const rows = (Array.isArray(b.bookIds) ? b.bookIds : []).map((id) => cat.books.get(Number(id))).filter((x): x is BookRow => !!x)
      for (const row of rows) await setMonitored(req, row, b.monitored !== false)
      catalogueOf.clear()
      res.status(202).json(rows.map((row) => bookJson(base(req), row)))
    })
  )
  /** The details a manager can edit, as the app shows them now. */
  async function details(row: BookRow) {
    const now = await effectiveBook(row.workId, providerOrder())
    return { overview: now.description ?? '', genres: now.genres, releaseDate: day(now.publishedDate ?? null) ?? day(row.releaseDate) }
  }
  /**
   * The edits in a book a manager sends back. These apps send the whole book each time, so only
   * what differs from what is shown now counts, and an empty value changes nothing: lists carry
   * no description or genres, and a book saved from a list must not lose them. Details are
   * cleared in the app itself. Lists take the title and date from the library's own rows, which
   * can differ from the details, so either one sent back is no edit.
   */
  async function editsIn(row: BookRow, body: Record<string, unknown>): Promise<Partial<Record<EditableField, unknown>>> {
    const now = await effectiveBook(row.workId, providerOrder())
    const changes: Partial<Record<EditableField, unknown>> = {}
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 500) : ''
    const shown = (s: string | null | undefined, max: number) => (s ?? '').trim().slice(0, max)
    if (title && title !== shown(now.title, 500) && title !== shown(row.title, 500)) changes.title = title
    const overview = typeof body.overview === 'string' ? body.overview.trim().slice(0, 20_000) : ''
    if (overview && overview !== shown(now.description, 20_000)) changes.description = overview
    const date = typeof body.releaseDate === 'string' ? /^\d{4}-\d{2}-\d{2}/.exec(body.releaseDate)?.[0] : undefined
    if (date && Number.isFinite(Date.parse(date)) && ![day(now.publishedDate ?? null), day(row.releaseDate)].includes(day(date))) changes.publishedDate = date
    if (Array.isArray(body.genres)) {
      const tidy = (list: unknown[]) => [...new Set(list.filter((g): g is string => typeof g === 'string').map((g) => g.trim().slice(0, 500)).filter(Boolean))].slice(0, 50)
      const genres = tidy(body.genres)
      if (genres.length && JSON.stringify(genres) !== JSON.stringify(tidy(now.genres))) changes.genres = genres
    }
    return changes
  }
  // Saving a book: its wanted switch for members, and its title, description, release date and
  // genres for admins, kept as the same kind of edit the app's own details page makes.
  r.put(
    '/api/v1/book/:id',
    member,
    wrap(async (req, res) => {
      const row = (await catalogue(req)).books.get(Number(req.params.id))
      // Checked afresh: the half-minute list is only for lists.
      if (!row || !(await canSeeWork(await requestAccess(req), row.workId))) return none(res)
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>
      const changes = await editsIn(row, body)
      const edited = Object.keys(changes).length > 0
      if (edited && req.user!.get('role') !== 'admin') return fail(res, 403, "Only an admin can change a book's details")
      if (typeof body.monitored === 'boolean' && body.monitored !== row.monitored) await setMonitored(req, row, body.monitored)
      if (edited) {
        const meta = await editBook(row.workId, changes, providerOrder())
        if ((await writesFiles(row.workId)) && services.queue) await services.queue.enqueue(WRITE_FILES_JOB, { workId: row.workId })
        row.title = meta.title
      }
      catalogueOf.clear()
      res.status(202).json({ ...bookJson(base(req), row), ...(await details(row)) })
    })
  )
  // "Delete" here only stops looking for the book. Books and files are removed in the app itself.
  r.delete(
    '/api/v1/book/:id',
    member,
    wrap(async (req, res) => {
      const row = (await catalogue(req)).books.get(Number(req.params.id))
      if (!row) return none(res)
      await setMonitored(req, row, false)
      catalogueOf.clear()
      res.json({})
    })
  )

  const wantedOf = async (req: Request, statuses: string[]) => visibleWanted(await requestAccess(req), await WantedItem.findAll({ where: { format, status: { [Op.in]: statuses } }, order: [['releaseDate', 'DESC'], ['createdAt', 'DESC']] }))
  r.get(
    '/api/v1/wanted/missing',
    wrap(async (req, res) => {
      const cat = await catalogue(req)
      const rows = (await wantedOf(req, ['wanted', 'grabbed'])).map((w) => cat.byWork.get(w.get('workId') as string)).filter((x): x is BookRow => !!x)
      res.json(paged(req, rows.map((b) => bookJson(base(req), b)), 'releaseDate'))
    })
  )
  r.get('/api/v1/wanted/cutoff', (req, res) => void res.json(paged(req, [], 'releaseDate')))
  r.get(
    '/api/v1/calendar',
    wrap(async (req, res) => {
      const dateOf = (v: unknown, fallback: Date) => (typeof v === 'string' && !Number.isNaN(new Date(v).getTime()) ? new Date(v) : fallback).toISOString().slice(0, 10)
      const from = dateOf(req.query.start, new Date())
      const to = dateOf(req.query.end, new Date(Date.now() + 30 * 86_400_000))
      const cat = await catalogue(req)
      const entries = (await calendarEntries(await requestAccess(req), from, to)).filter((e) => e.format === format)
      res.json(entries.map((e) => cat.byWork.get(e.workId as string)).filter((x): x is BookRow => !!x).map((b) => bookJson(base(req), b)))
    })
  )

  async function downloads(req: Request, statuses: readonly string[]) {
    const rows = await Download.findAll({ where: { format, status: { [Op.in]: [...statuses] } }, order: [['createdAt', 'DESC']], limit: 500 })
    return visibleDownloads(await requestAccess(req), rows)
  }
  async function queueJson(req: Request, rows: Download[]) {
    const cat = await catalogue(req)
    const numbers = await numbersFor('download', rows.map((d) => d.get('id') as string))
    const clients = new Map((await ClientConnection.findAll({ attributes: ['id', 'name'] })).map((c) => [c.get('id') as string, c.get('name') as string]))
    return rows.map((d) => {
      const book = cat.byWork.get(d.get('workId') as string)
      const status = d.get('status') as string
      const size = Number((d.get('release') as { size?: number } | null)?.size ?? 0) || 0
      return {
        id: numbers.get(d.get('id') as string)!,
        bookId: book?.id ?? 0,
        authorId: book?.author ?? 0,
        title: d.get('title'),
        size,
        sizeleft: Math.round(size * (1 - Math.min(1, Math.max(0, Number(d.get('progress') ?? 0))))),
        status: status === 'sent' ? 'queued' : status === 'downloading' ? 'downloading' : 'completed',
        trackedDownloadStatus: 'ok',
        trackedDownloadState: status === 'importing' ? 'importing' : status === 'completed' ? 'importPending' : 'downloading',
        statusMessages: [],
        downloadId: d.get('ref') ?? '',
        protocol: d.get('protocol') === 'usenet' ? 'usenet' : 'torrent',
        downloadClient: clients.get(d.get('clientId') as string) ?? '',
        added: iso(d.get('createdAt') as Date)
      }
    })
  }
  r.get('/api/v1/queue', wrap(async (req, res) => res.json(paged(req, await queueJson(req, await downloads(req, ACTIVE_DOWNLOAD)), 'timeleft'))))
  r.get('/api/v1/queue/details', wrap(async (req, res) => res.json(await queueJson(req, await downloads(req, ACTIVE_DOWNLOAD)))))
  r.get(
    '/api/v1/queue/status',
    wrap(async (req, res) => {
      const count = (await downloads(req, ACTIVE_DOWNLOAD)).length
      res.json({ totalCount: count, count, unknownCount: 0, errors: false, warnings: false, unknownErrors: false, unknownWarnings: false })
    })
  )
  r.delete(
    '/api/v1/queue/:id',
    member,
    wrap(async (req, res) => {
      const id = await targetOf('download', req.params.id)
      const d = id ? (await visibleDownloads(await requestAccess(req), await Download.findAll({ where: { id, format } })))[0] : undefined
      if (!d) return none(res)
      const blocklist = req.query.blocklist === 'true'
      const client = await ClientConnection.findByPk(d.get('clientId') as string)
      if (services.plugins && client && d.get('ref') && ['sent', 'downloading', 'completed'].includes(d.get('status') as string)) {
        try {
          await services.plugins.invoke(client.get('pluginId') as string, 'download-client', 'remove', [await liveSettings(client), d.get('ref'), req.query.removeFromClient !== 'false'])
        } catch {
          // Gone from the client already.
        }
      }
      const wantedId = ['imported', 'failed', 'removed'].includes(d.get('status') as string) ? null : await failDownload(d, 'Removed by hand', { blocklist })
      d.set('status', 'removed')
      await d.save()
      if (wantedId && blocklist && services.queue) await services.queue.enqueue(SEARCH_JOB, { wantedId, manual: true })
      res.json({})
    })
  )
  r.get(
    '/api/v1/history',
    wrap(async (req, res) => {
      const rows = await downloads(req, ['imported', 'failed'])
      const cat = await catalogue(req)
      const numbers = await numbersFor('download', rows.map((d) => d.get('id') as string))
      res.json(
        paged(
          req,
          rows.map((d) => {
            const book = cat.byWork.get(d.get('workId') as string)
            return { id: numbers.get(d.get('id') as string)!, bookId: book?.id ?? 0, authorId: book?.author ?? 0, sourceTitle: d.get('title'), date: iso(d.get('updatedAt') as Date), eventType: d.get('status') === 'imported' ? 'bookFileImported' : 'downloadFailed', data: {} }
          }),
          'date'
        )
      )
    })
  )

  // Commands: searches are run; housekeeping these apps ask for (refreshes, rescans) is the server's own job.
  const commands: Record<string, unknown>[] = []
  r.get('/api/v1/command', (_req, res) => void res.json(commands))
  r.get('/api/v1/command/:id', (req, res) => {
    const c = commands.find((x) => x.id === Number(req.params.id))
    if (!c) return none(res)
    res.json(c)
  })
  r.post(
    '/api/v1/command',
    member,
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { name?: unknown; bookIds?: unknown; authorId?: unknown }
      const name = String(b.name ?? '')
      if (!name) return fail(res, 400, 'A command name is needed')
      const cat = await catalogue(req)
      let works: string[] = []
      if (name === 'BookSearch') works = (Array.isArray(b.bookIds) ? b.bookIds : []).map((id) => cat.books.get(Number(id))?.workId).filter((x): x is string => !!x)
      if (name === 'AuthorSearch') works = (cat.authors.get(Number(b.authorId))?.books ?? []).map((x) => x.workId)
      let searches = 0
      if (name === 'MissingBookSearch' || works.length) {
        const rows = (await wantedOf(req, ['wanted'])).filter((w) => name === 'MissingBookSearch' || works.includes(w.get('workId') as string))
        if (!services.queue) throw new Error('Job queue is not running')
        for (const w of rows) await services.queue.enqueue(SEARCH_JOB, { wantedId: w.get('id'), manual: name !== 'MissingBookSearch' })
        searches = rows.length
      }
      const now = new Date().toISOString()
      const command = { id: (Number(commands.at(-1)?.id) || 0) + 1, name, commandName: name, message: searches ? `Searching for ${searches} book${searches === 1 ? '' : 's'}` : 'Completed', body: { ...b, sendUpdatesToClient: false }, priority: 'normal', status: 'completed', result: 'successful', queued: now, started: now, ended: now, trigger: 'manual', stateChangeTime: now, sendUpdatesToClient: false, updateScheduledTask: false }
      commands.push(command)
      if (commands.length > 50) commands.shift()
      res.status(201).json(command)
    })
  )

  // Indexers, for an indexer manager that keeps them in step. Admins only, and keys are never sent back.
  const znab = () => IndexerConnection.findAll({ where: { pluginId: { [Op.in]: [TORZNAB, NEWZNAB] } }, order: [['name', 'ASC']] })
  const isTorrent = (c: IndexerConnection) => c.get('pluginId') === TORZNAB
  const indexerRow = async (req: Request) => {
    const id = await targetOf('indexer', req.params.id)
    return id ? await IndexerConnection.findOne({ where: { id, pluginId: { [Op.in]: [TORZNAB, NEWZNAB] } } }) : null
  }
  const torrentIn = (body: unknown) => String((body as { implementation?: unknown })?.implementation ?? '').toLowerCase() !== 'newznab'
  r.get('/api/v1/indexer', admin, wrap(async (_req, res) => res.json(await Promise.all((await znab()).map((c) => indexerJson(c, isTorrent(c)))))))
  r.get('/api/v1/indexer/schema', admin, wrap(async (_req, res) => res.json([await indexerJson(null, false), await indexerJson(null, true)])))
  r.post(
    '/api/v1/indexer/test',
    admin,
    wrap(async (req, res) => {
      // Checks what was sent; the indexer itself is tried when a search first uses it.
      indexerInput((req.body ?? {}) as Record<string, unknown>, torrentIn(req.body))
      res.json({})
    })
  )
  r.get(
    '/api/v1/indexer/:id',
    admin,
    wrap(async (req, res) => {
      const c = await indexerRow(req)
      if (!c) return none(res)
      res.json(await indexerJson(c, isTorrent(c)))
    })
  )
  async function saveIndexer(body: Record<string, unknown>, existing: IndexerConnection | null) {
    const torrent = existing ? isTorrent(existing) : torrentIn(body)
    const { manager, ...input } = indexerInput(body, torrent)
    const saved = await saveConnection('indexer', input, existing ? (existing.get('id') as string) : undefined)
    // Values only the indexer manager cares about are kept beside the plugin's own settings, so it sees them unchanged next time.
    saved.set('settings', { ...(saved.get('settings') as Record<string, unknown>), manager })
    await saved.save()
    return saved as IndexerConnection
  }
  r.post(
    '/api/v1/indexer',
    admin,
    wrap(async (req, res) => {
      const saved = await saveIndexer((req.body ?? {}) as Record<string, unknown>, null)
      res.status(201).json(await indexerJson(saved, isTorrent(saved)))
    })
  )
  r.put(
    '/api/v1/indexer/:id',
    admin,
    wrap(async (req, res) => {
      const c = await indexerRow(req)
      if (!c) return none(res)
      const saved = await saveIndexer((req.body ?? {}) as Record<string, unknown>, c)
      res.status(202).json(await indexerJson(saved, isTorrent(saved)))
    })
  )
  r.delete(
    '/api/v1/indexer/:id',
    admin,
    wrap(async (req, res) => {
      const c = await indexerRow(req)
      if (!c) return none(res)
      await c.destroy()
      res.json({})
    })
  )

  r.use((_req, res) => none(res))
  return r
}
