import { existsSync } from 'node:fs'
import express, { type Request, type Response, type Router } from 'express'
import { Op, type Sequelize } from 'sequelize'
import { Contributor, Edition, File, Holding, Library, Series } from '../model/index.js'
import { comicPage, comicPageCount } from '../comics/pages.js'
import { coverFor } from './covers.js'
import { cachedAccess, canSeeFile, canSeeWork } from '../auth/access.js'
import { readerAuth } from './auth.js'

/** An id no library has, for a filter that must match nothing. */
const NO_LIBRARY = '00000000-0000-0000-0000-000000000000'
import { DeviceCatalog, feedWork, MIME, extOf, type CatalogFilter, type FeedWork } from './catalog.js'

/**
 * OPDS catalogues for e-readers and reading apps: OPDS 1.2 (Atom) under /opds/v1.2 and
 * OPDS 2.0 (JSON) under /opds/v2. Readers sign in with HTTP Basic; readers that can't use
 * the link with a device token, /opds/t/<token>/...
 */

const PAGE = 50
const NAV = 'application/atom+xml;profile=opds-catalog;kind=navigation'
const ACQ = 'application/atom+xml;profile=opds-catalog;kind=acquisition'
const OPDS2 = 'application/opds+json'

const xml = (s: unknown) =>
  String(s ?? '')
    // Characters XML 1.0 can't carry at all.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

const iso = (d: Date | string | undefined) => (d ? new Date(d).toISOString() : new Date().toISOString())

function pageOf(req: Request) {
  const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1)
  return { page, offset: (page - 1) * PAGE }
}

function filterFor(req: Request): CatalogFilter {
  const settings = (req.device?.get('settings') as { libraryIds?: string[] }) ?? {}
  const access = cachedAccess(req)
  let libraryIds = settings.libraryIds?.length ? settings.libraryIds : undefined
  // A device never shows libraries its owner can't use.
  if (access?.libraryIds) libraryIds = (libraryIds ?? access.libraryIds).filter((id) => access.libraryIds!.includes(id))
  if (libraryIds && !libraryIds.length) libraryIds = [NO_LIBRARY]
  return { libraryIds, access }
}

interface FeedSpec {
  id: string
  title: string
  path: string
  kind: 'navigation' | 'acquisition'
  page?: number
  total?: number
}

export function opdsRouter(sequelize: Sequelize): Router {
  const catalog = new DeviceCatalog(sequelize)
  const r = express.Router({ mergeParams: true })
  r.use(readerAuth('opds'))

  // The catalogue root, whichever sub-router is answering: /opds or /opds/t/<token>.
  const base = (req: Request) => req.baseUrl.replace(/\/(v1\.2|v2)$/, '')

  // ---------------------------------------------------------------- shared listing logic

  type Listing =
    | { kind: 'works'; title: string; filter: CatalogFilter; order: 'recent' | 'title' | 'series' }
    | { kind: 'authors' | 'series' | 'libraries'; title: string }

  function listing(req: Request, name: string): Listing | null {
    const filter = filterFor(req)
    const id = typeof req.params.id === 'string' ? req.params.id : undefined
    switch (name) {
      case 'new':
        return { kind: 'works', title: 'Recently added', filter, order: 'recent' }
      case 'all':
        return { kind: 'works', title: 'All books', filter, order: 'title' }
      case 'search': {
        // OPDS 1.2 search sends q, OPDS 2.0 sends query.
        const q = String(req.query.q ?? req.query.query ?? '')
        return { kind: 'works', title: `Search: ${q}`, filter: { ...filter, query: q }, order: 'title' }
      }
      case 'author':
        return { kind: 'works', title: 'Author', filter: { ...filter, contributorId: id }, order: 'title' }
      case 'series-books':
        return { kind: 'works', title: 'Series', filter: { ...filter, seriesId: id }, order: 'series' }
      case 'library':
        if (filter.libraryIds && id && !filter.libraryIds.includes(id)) return null
        return { kind: 'works', title: 'Library', filter: { ...filter, libraryIds: id ? [id] : filter.libraryIds }, order: 'title' }
      case 'authors':
        return { kind: 'authors', title: 'Authors' }
      case 'series':
        return { kind: 'series', title: 'Series' }
      case 'libraries':
        return { kind: 'libraries', title: 'Libraries' }
    }
    return null
  }

  async function heading(l: Listing, req: Request) {
    const id = String(req.params.id ?? '')
    if (l.kind === 'works' && l.filter.contributorId) return ((await Contributor.findByPk(id))?.get('name') as string) ?? l.title
    if (l.kind === 'works' && l.filter.seriesId) return ((await Series.findByPk(id))?.get('name') as string) ?? l.title
    if (l.kind === 'works' && req.path.startsWith('/library')) return ((await Library.findByPk(id))?.get('name') as string) ?? l.title
    return l.title
  }

  async function navItems(l: Listing, req: Request, offset: number) {
    const filter = filterFor(req)
    if (l.kind === 'authors') {
      const { total, rows } = await catalog.contributors(filter, offset, PAGE)
      return { total, items: rows.map((c) => ({ id: c.get('id') as string, title: c.get('name') as string, href: `author/${c.get('id')}` })) }
    }
    if (l.kind === 'series') {
      const { total, rows } = await catalog.series(filter, offset, PAGE)
      return { total, items: rows.map((s) => ({ id: s.get('id') as string, title: s.get('name') as string, href: `series/${s.get('id')}` })) }
    }
    const where = filter.libraryIds ? { id: { [Op.in]: filter.libraryIds } } : {}
    const libs = await Library.findAll({ where: { ...where, type: { [Op.in]: ['books', 'comics', 'manga'] } }, order: [['name', 'ASC']] })
    return { total: libs.length, items: libs.map((lib) => ({ id: lib.get('id') as string, title: lib.get('name') as string, href: `library/${lib.get('id')}` })) }
  }

  const ROOT = [
    { name: 'new', title: 'Recently added', text: 'The newest books in your library', rel: 'http://opds-spec.org/sort/new', acq: true },
    { name: 'all', title: 'All books', text: 'Every book, by title', rel: 'subsection', acq: true },
    { name: 'authors', title: 'Authors', text: 'Books by author', rel: 'subsection', acq: false },
    { name: 'series', title: 'Series', text: 'Books by series', rel: 'subsection', acq: false },
    { name: 'libraries', title: 'Libraries', text: 'Books by library', rel: 'subsection', acq: false }
  ]

  // ---------------------------------------------------------------- OPDS 1.2 (Atom)

  function atomFeed(req: Request, spec: FeedSpec, body: string) {
    const b = `${base(req)}/v1.2`
    const self = `${b}/${spec.path}`
    const type = spec.kind === 'navigation' ? NAV : ACQ
    const links = [
      `<link rel="self" href="${xml(self + (spec.page && spec.page > 1 ? `${self.includes('?') ? '&' : '?'}page=${spec.page}` : ''))}" type="${type}"/>`,
      `<link rel="start" href="${xml(`${b}/catalog`)}" type="${NAV}"/>`,
      `<link rel="up" href="${xml(`${b}/catalog`)}" type="${NAV}"/>`,
      `<link rel="search" href="${xml(`${b}/opensearch.xml`)}" type="application/opensearchdescription+xml"/>`
    ]
    let paging = ''
    if (spec.total !== undefined && spec.page) {
      const join = self.includes('?') ? '&' : '?'
      const last = Math.max(1, Math.ceil(spec.total / PAGE))
      if (spec.page > 1) links.push(`<link rel="previous" href="${xml(`${self}${join}page=${spec.page - 1}`)}" type="${type}"/>`, `<link rel="first" href="${xml(self)}" type="${type}"/>`)
      if (spec.page < last) links.push(`<link rel="next" href="${xml(`${self}${join}page=${spec.page + 1}`)}" type="${type}"/>`, `<link rel="last" href="${xml(`${self}${join}page=${last}`)}" type="${type}"/>`)
      paging = `<opensearch:totalResults>${spec.total}</opensearch:totalResults><opensearch:itemsPerPage>${PAGE}</opensearch:itemsPerPage><opensearch:startIndex>${(spec.page - 1) * PAGE + 1}</opensearch:startIndex>`
    }
    return (
      `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/terms/" xmlns:opds="http://opds-spec.org/2010/catalog" xmlns:opensearch="http://a9.com/-/spec/opensearch/1.1/" xmlns:pse="http://vaemendis.net/opds-pse/ns">` +
      `<id>urn:biblionox:${xml(spec.id)}</id><title>${xml(spec.title)}</title><updated>${iso(undefined)}</updated>` +
      `<author><name>Biblionox</name></author>${links.join('')}${paging}${body}</feed>`
    )
  }

  const fileHref = (req: Request, f: FeedWork['files'][number]) => `${base(req)}/files/${f.id}/${encodeURIComponent(f.name)}`

  /** Page counts of the CBZ comics in a feed, for page streaming. One that can't be read gets no streaming link. */
  async function pageCounts(feed: FeedWork[]): Promise<Map<string, number>> {
    const ids = feed.flatMap((w) => w.files.filter((f) => f.ext === 'cbz').map((f) => f.id))
    const out = new Map<string, number>()
    if (!ids.length) return out
    for (const f of await File.findAll({ attributes: ['id', 'path'], where: { id: { [Op.in]: ids } } })) {
      try {
        const n = await comicPageCount(f.get('path') as string)
        if (n) out.set(f.get('id') as string, n)
      } catch {
        // Not readable as a zip: the download link still works.
      }
    }
    return out
  }

  function atomEntry(req: Request, w: FeedWork, pages: Map<string, number> = new Map()) {
    const parts = [
      `<entry><title>${xml(w.title)}</title><id>urn:uuid:${w.id}</id><updated>${iso(w.updatedAt)}</updated><published>${iso(w.createdAt)}</published>`,
      ...w.authors.map((a) => `<author><name>${xml(a.name)}</name><uri>${xml(`${base(req)}/v1.2/author/${a.id}`)}</uri></author>`),
      w.language ? `<dc:language>${xml(w.language)}</dc:language>` : '',
      w.publisher ? `<dc:publisher>${xml(w.publisher)}</dc:publisher>` : '',
      w.releaseDate ? `<dc:issued>${xml(w.releaseDate)}</dc:issued>` : '',
      w.isbn ? `<dc:identifier>urn:isbn:${xml(w.isbn)}</dc:identifier>` : '',
      w.description ? `<summary type="text">${xml(w.description.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 2000))}</summary>` : '',
      ...w.series.map((s) => `<category scheme="urn:biblionox:series" term="${xml(s.name)}" label="${xml(s.position ? `${s.name} #${s.position}` : s.name)}"/>`),
      ...(w.files.some((f) => f.ext === 'epub')
        ? [`<link rel="http://opds-spec.org/image" href="${xml(`${base(req)}/covers/${w.id}`)}" type="image/jpeg"/>`, `<link rel="http://opds-spec.org/image/thumbnail" href="${xml(`${base(req)}/covers/${w.id}`)}" type="image/jpeg"/>`]
        : []),
      ...w.files.map((f) => `<link rel="http://opds-spec.org/acquisition" href="${xml(fileHref(req, f))}" type="${f.mime}"${f.size ? ` length="${f.size}"` : ''} title="${xml(f.ext.toUpperCase())}"/>`),
      // Page streaming (OPDS-PSE): comic apps read a page at a time. The braces are the spec's placeholders.
      ...w.files
        .filter((f) => pages.has(f.id))
        .map((f) => `<link rel="http://vaemendis.net/opds-pse/stream" href="${xml(`${base(req)}/pages/${f.id}/{pageNumber}?width={maxWidth}`)}" type="image/jpeg" pse:count="${pages.get(f.id)}"/>`),
      ...w.series.map((s) => `<link rel="related" href="${xml(`${base(req)}/v1.2/series/${s.id}`)}" type="${ACQ}" title="${xml(`More in ${s.name}`)}"/>`),
      '</entry>'
    ]
    return parts.join('')
  }

  const v1 = express.Router({ mergeParams: true })

  v1.get(['/', '/catalog'], (req, res) => {
    const b = `${base(req)}/v1.2`
    const entries = ROOT.map(
      (e) =>
        `<entry><title>${xml(e.title)}</title><id>urn:biblionox:${e.name}</id><updated>${iso(undefined)}</updated><content type="text">${xml(e.text)}</content>` +
        `<link rel="${e.rel}" href="${xml(`${b}/${e.name}`)}" type="${e.acq ? ACQ : NAV}"/></entry>`
    ).join('')
    res.type(NAV).send(atomFeed(req, { id: 'root', title: 'Biblionox', path: 'catalog', kind: 'navigation' }, entries))
  })

  v1.get('/opensearch.xml', (req, res) => {
    const b = `${base(req)}/v1.2`
    res
      .type('application/opensearchdescription+xml')
      .send(
        `<?xml version="1.0" encoding="UTF-8"?>\n<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/"><ShortName>Biblionox</ShortName><Description>Search your library</Description><InputEncoding>UTF-8</InputEncoding><OutputEncoding>UTF-8</OutputEncoding>` +
          `<Url type="${ACQ}" template="${xml(`${b}/search?q={searchTerms}`)}"/></OpenSearchDescription>`
      )
  })

  const v1List = (name: string) => async (req: Request, res: Response) => {
    const l = listing(req, name)
    if (!l) return void res.status(404).send('Not found')
    const { page, offset } = pageOf(req)
    const path = req.path.replace(/^\//, '') + (name === 'search' ? `?q=${encodeURIComponent(String(req.query.q ?? ''))}` : '')
    const title = await heading(l, req)
    if (l.kind === 'works') {
      const { total, works } = await catalog.works(l.filter, l.order, offset, PAGE)
      const feed = works.map((w) => feedWork(w))
      const pages = await pageCounts(feed)
      const body = feed.map((w) => atomEntry(req, w, pages)).join('')
      return void res.type(ACQ).send(atomFeed(req, { id: path, title, path, kind: 'acquisition', page, total }, body))
    }
    const { total, items } = await navItems(l, req, offset)
    const b = `${base(req)}/v1.2`
    const body = items
      .map((i) => `<entry><title>${xml(i.title)}</title><id>urn:uuid:${i.id}</id><updated>${iso(undefined)}</updated><link rel="subsection" href="${xml(`${b}/${i.href}`)}" type="${ACQ}"/></entry>`)
      .join('')
    res.type(NAV).send(atomFeed(req, { id: path, title, path, kind: 'navigation', page, total }, body))
  }

  for (const name of ['new', 'all', 'search', 'authors', 'series', 'libraries']) v1.get(`/${name}`, wrap(v1List(name)))
  v1.get('/author/:id', wrap(v1List('author')))
  v1.get('/series/:id', wrap(v1List('series-books')))
  v1.get('/library/:id', wrap(v1List('library')))

  // ---------------------------------------------------------------- OPDS 2.0 (JSON)

  function publication(req: Request, w: FeedWork) {
    return {
      metadata: {
        '@type': 'http://schema.org/Book',
        identifier: `urn:uuid:${w.id}`,
        title: w.title,
        ...(w.subtitle ? { subtitle: w.subtitle } : {}),
        author: w.authors.map((a) => ({ name: a.name, links: [{ href: `${base(req)}/v2/author/${a.id}`, type: OPDS2 }] })),
        ...(w.language ? { language: w.language } : {}),
        ...(w.publisher ? { publisher: w.publisher } : {}),
        ...(w.releaseDate ? { published: w.releaseDate } : {}),
        ...(w.description ? { description: w.description } : {}),
        modified: iso(w.updatedAt),
        ...(w.series.length
          ? { belongsTo: { series: w.series.map((s) => ({ name: s.name, ...(s.position && Number.isFinite(Number(s.position)) ? { position: Number(s.position) } : {}), links: [{ href: `${base(req)}/v2/series/${s.id}`, type: OPDS2 }] })) } }
          : {})
      },
      links: w.files.map((f) => ({ rel: 'http://opds-spec.org/acquisition', href: fileHref(req, f), type: f.mime, ...(f.size ? { length: f.size } : {}) })),
      images: w.files.some((f) => f.ext === 'epub') ? [{ href: `${base(req)}/covers/${w.id}`, type: 'image/jpeg' }] : []
    }
  }

  function opds2Links(req: Request, path: string, page?: number, total?: number) {
    const b = `${base(req)}/v2`
    const self = `${b}/${path}`
    const join = self.includes('?') ? '&' : '?'
    const links: Record<string, unknown>[] = [
      { rel: 'self', href: page && page > 1 ? `${self}${join}page=${page}` : self, type: OPDS2 },
      { rel: 'start', href: `${b}/catalog`, type: OPDS2 },
      { rel: 'search', href: `${b}/search{?query}`, type: OPDS2, templated: true }
    ]
    if (page && total !== undefined) {
      const last = Math.max(1, Math.ceil(total / PAGE))
      if (page > 1) links.push({ rel: 'previous', href: `${self}${join}page=${page - 1}`, type: OPDS2 }, { rel: 'first', href: self, type: OPDS2 })
      if (page < last) links.push({ rel: 'next', href: `${self}${join}page=${page + 1}`, type: OPDS2 }, { rel: 'last', href: `${self}${join}page=${last}`, type: OPDS2 })
    }
    return links
  }

  const v2 = express.Router({ mergeParams: true })

  v2.get(['/', '/catalog'], (req, res) => {
    const b = `${base(req)}/v2`
    res.type(OPDS2).json({
      metadata: { title: 'Biblionox' },
      links: opds2Links(req, 'catalog'),
      navigation: ROOT.map((e) => ({ href: `${b}/${e.name}`, title: e.title, type: OPDS2, rel: e.rel }))
    })
  })

  const v2List = (name: string) => async (req: Request, res: Response) => {
    const l = listing(req, name)
    if (!l) return void res.status(404).json({ error: 'Not found' })
    const { page, offset } = pageOf(req)
    const path = req.path.replace(/^\//, '') + (name === 'search' ? `?query=${encodeURIComponent(String(req.query.query ?? req.query.q ?? ''))}` : '')
    const title = await heading(l, req)
    if (l.kind === 'works') {
      const { total, works } = await catalog.works(l.filter, l.order, offset, PAGE)
      return void res.type(OPDS2).json({
        metadata: { title, numberOfItems: total, itemsPerPage: PAGE, currentPage: page },
        links: opds2Links(req, path, page, total),
        publications: works.map((w) => publication(req, feedWork(w)))
      })
    }
    const { total, items } = await navItems(l, req, offset)
    const b = `${base(req)}/v2`
    res.type(OPDS2).json({
      metadata: { title, numberOfItems: total, itemsPerPage: PAGE, currentPage: page },
      links: opds2Links(req, path, page, total),
      navigation: items.map((i) => ({ href: `${b}/${i.href}`, title: i.title, type: OPDS2 }))
    })
  }

  for (const name of ['new', 'all', 'search', 'authors', 'series', 'libraries']) v2.get(`/${name}`, wrap(v2List(name)))
  v2.get('/author/:id', wrap(v2List('author')))
  v2.get('/series/:id', wrap(v2List('series-books')))
  v2.get('/library/:id', wrap(v2List('library')))

  // ---------------------------------------------------------------- downloads

  r.get(
    ['/files/:fileId', '/files/:fileId/:name'],
    wrap(async (req, res) => {
      const file = await File.findByPk(String(req.params.fileId))
      const filePath = file?.get('path') as string | undefined
      if (!file || !filePath || !MIME[extOf(filePath)] || !existsSync(filePath)) return void res.status(404).send('Not found')
      if (!(await canSeeFile(cachedAccess(req)!, file.get('id') as string))) return void res.status(404).send('Not found')
      // A device limited to some libraries can't fetch files from the others.
      const libs = filterFor(req).libraryIds
      if (libs) {
        const holding = await Holding.findByPk(file.get('holdingId') as string, { attributes: ['libraryId'] })
        if (!libs.includes(holding?.get('libraryId') as string)) return void res.status(404).send('Not found')
      }
      await sendFile(res, filePath, MIME[extOf(filePath)])
    })
  )

  // One page of a comic, counted from 0, for page streaming.
  r.get(
    '/pages/:fileId/:page',
    wrap(async (req, res) => {
      const index = Number(req.params.page)
      const file = await File.findByPk(String(req.params.fileId))
      const filePath = file?.get('path') as string | undefined
      if (!file || !filePath || !Number.isInteger(index) || index < 0 || !existsSync(filePath)) return void res.status(404).send('Not found')
      if (!(await canSeeFile(cachedAccess(req)!, file.get('id') as string))) return void res.status(404).send('Not found')
      const libs = filterFor(req).libraryIds
      if (libs) {
        const holding = await Holding.findByPk(file.get('holdingId') as string, { attributes: ['libraryId'] })
        if (!libs.includes(holding?.get('libraryId') as string)) return void res.status(404).send('Not found')
      }
      const page = await comicPage(filePath, index).catch(() => null)
      if (!page) return void res.status(404).send('No such page')
      res.setHeader('Cache-Control', 'private, max-age=86400')
      res.type(page.mime).send(Buffer.from(page.data.buffer, page.data.byteOffset, page.data.byteLength))
    })
  )

  // The cover inside the work's EPUB. The type in feeds is a hint; the real one is sent here.
  r.get(
    '/covers/:workId',
    wrap(async (req, res) => {
      const libs = filterFor(req).libraryIds
      // Covers follow the same rules as the books: age limits and hidden tags included.
      const access = cachedAccess(req)
      if (access && !(await canSeeWork(access, String(req.params.workId)))) return void res.status(404).send('No cover')
      const editions = await Edition.findAll({
        where: { workId: String(req.params.workId), format: 'ebook' },
        include: [{ model: Holding, as: 'holdings', where: { kind: 'local', ...(libs ? { libraryId: { [Op.in]: libs } } : {}) }, include: [{ model: File, as: 'files' }] }]
      })
      const epub = editions
        .flatMap((e) => (e.get('holdings') as Holding[]).flatMap((h) => h.get('files') as File[]))
        .map((f) => f.get('path') as string)
        .find((p) => extOf(p) === 'epub')
      const cover = epub ? await coverFor(epub) : null
      if (!cover) return void res.status(404).send('No cover')
      res.setHeader('Cache-Control', 'private, max-age=86400')
      res.type(cover.type).sendFile(cover.path, { dotfiles: 'allow' })
    })
  )

  r.use('/v1.2', v1)
  r.use('/v2', v2)
  r.get('/', (req, res) => res.redirect(`${base(req)}/v1.2/catalog`))
  return r
}

/**
 * A Content-Disposition header that keeps a non-ASCII name intact for every reader.
 * Browsers use filename*, which RFC 6266 says wins. KOReader only reads filename="...",
 * so that part carries the name's raw UTF-8 bytes rather than an ASCII stand-in.
 */
export function downloadDisposition(name: string): string {
  // eslint-disable-next-line no-control-regex
  const safe = name.replace(/[\x00-\x1f\x7f"\\]/g, '_')
  const utf8Bytes = Buffer.from(safe, 'utf8').toString('latin1')
  const encoded = encodeURIComponent(safe).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  return `attachment; filename="${utf8Bytes}"; filename*=UTF-8''${encoded}`
}

/** Sends a file as a download, with range support for readers that resume. */
export function sendFile(res: Response, filePath: string, mime: string, downloadName?: string) {
  const name = downloadName ?? filePath.split(/[\\/]/).pop()!
  return new Promise<void>((resolve, reject) => {
    res.sendFile(
      filePath,
      { headers: { 'Content-Type': mime, 'Content-Disposition': downloadDisposition(name) }, dotfiles: 'allow' },
      (err) => (err && !res.headersSent ? reject(err) : resolve())
    )
  })
}

const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response) => {
    fn(req, res).catch((err) => {
      console.error('opds error', err)
      if (!res.headersSent) res.status(500).send('Server error')
    })
  }
