import { XMLParser } from 'fast-xml-parser'
import { EXT_OF_TYPE, type CatalogueFormat } from './formats.js'

// Reads the pages of a book catalogue: OPDS 1.x, which is an Atom feed, and OPDS 2.0, which is
// JSON. Both come out as the same simple page: places to go, books to look at, and a search.

export interface CatalogueLink {
  title: string
  url: string
  about?: string
  count?: number
}
export interface CatalogueBook {
  id: string
  title: string
  authors: string[]
  summary?: string
  language?: string
  publisher?: string
  published?: string
  series?: { name: string; position?: string }
  subjects: string[]
  cover?: string
  files: { url: string; format: CatalogueFormat; size?: number }[]
  /** The site only lends or sells it, so there is nothing to add. */
  elsewhere?: string
  /** The page with the whole entry, where the list only shows part of it. */
  more?: string
}
export interface CataloguePage {
  title: string
  places: CatalogueLink[]
  books: CatalogueBook[]
  /** Ways to narrow the list, by group. */
  filters: { group: string; links: (CatalogueLink & { active: boolean })[] }[]
  next?: string
  previous?: string
  total?: number
  /** An address with {searchTerms} in it, or of a document that has one. */
  search?: { template?: string; description?: string }
}

type Bag = Record<string, unknown>
const list = <T = Bag>(v: unknown): T[] => (v === undefined || v === null ? [] : Array.isArray(v) ? (v as T[]) : [v as T])
const xml = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  processEntities: { enabled: true, maxTotalExpansions: 200_000, maxEntityCount: 100 },
  htmlEntities: true,
  // The markup inside a description is text to us, not structure.
  stopNodes: ['*.content', '*.summary']
})

const textOf = (v: unknown): string | undefined => {
  if (v === undefined || v === null) return undefined
  if (Array.isArray(v)) return textOf(v[0])
  const s = typeof v === 'object' ? ((v as Bag)['#text'] as string | undefined) : String(v)
  return s?.toString().trim() || undefined
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const decoded = (s: string) => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (whole, e: string) => (e[0] === '#' ? String.fromCodePoint(Math.min(0x10ffff, /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) || 32) : (ENTITIES[e.toLowerCase()] ?? whole)))

/** A description as plain text, whatever markup it came in. */
export function plain(v: unknown, max = 2000): string | undefined {
  let s = textOf(v)
  if (!s) return undefined
  s = s.replace(/^<!\[CDATA\[|\]\]>$/g, '')
  // Descriptions sent as escaped markup need a second pass for the tags inside.
  if (/&lt;\/?[a-z]/i.test(s)) s = decoded(s)
  s = decoded(s.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '').replace(/<\/(p|div|li|h\d)>|<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, ''))
  s = s.replace(/[ \t\r]+/g, ' ').replace(/ ?\n[\s]*/g, '\n').trim()
  return s ? s.slice(0, max) : undefined
}

function address(href: unknown, base: string): string | undefined {
  if (typeof href !== 'string' || !href.trim()) return undefined
  try {
    const u = new URL(href.trim(), base)
    return /^https?:$/.test(u.protocol) ? u.toString() : undefined
  } catch {
    return undefined
  }
}

const typeName = (t: unknown) => String(t ?? '').split(';')[0].trim().toLowerCase()
const isAtom = (t: unknown) => typeName(t) === 'application/atom+xml'
const isJson = (t: unknown) => ['application/opds+json', 'application/opds-publication+json'].includes(typeName(t))
/** Files can be had when the rel says so plainly; the others are for sale, on loan or a taste. */
const FREE = /^http:\/\/opds-spec\.org\/acquisition(\/open-access)?$/
const HELD = /^http:\/\/opds-spec\.org\/acquisition\/(buy|borrow|subscribe|sample|preview)$/

function formatOf(type: unknown, url: string): CatalogueFormat | undefined {
  const known = EXT_OF_TYPE[typeName(type)]
  const ext = /\.([a-z0-9]+)(?:$|\?)/i.exec(new URL(url).pathname + '')?.[1]?.toLowerCase()
  // A general type says less than the file's own name.
  if (!known || typeName(type) === 'application/octet-stream' || typeName(type) === 'application/zip') return (Object.values(EXT_OF_TYPE) as string[]).includes(ext ?? '') ? (ext as CatalogueFormat) : known
  return known
}

/** Best for reading first. */
const ORDER: CatalogueFormat[] = ['epub', 'kepub', 'azw3', 'mobi', 'fb2', 'pdf', 'cbz', 'cbr', 'cb7', 'm4b', 'mp3', 'txt']
const sorted = (files: CatalogueBook['files']) => {
  const seen = new Set<string>()
  return files.filter((f) => !seen.has(f.url) && seen.add(f.url)).sort((a, b) => ORDER.indexOf(a.format) - ORDER.indexOf(b.format))
}

function atomBook(e: Bag, base: string): CatalogueBook | null {
  const title = plain(e.title, 500)
  if (!title) return null
  const files: CatalogueBook['files'] = []
  let elsewhere: string | undefined
  let cover: string | undefined
  let small: string | undefined
  let more: string | undefined
  for (const l of list(e.link)) {
    const rel = String(l['@_rel'] ?? '')
    const href = String(l['@_href'] ?? '')
    if (/^http:\/\/opds-spec\.org\/image/.test(rel) || /stanza\/cover-image|^x-stanza-cover-image/.test(rel)) {
      const pic = /^data:image\/(png|jpe?g|gif|webp);base64,/i.test(href) ? href : address(href, base)
      if (/thumbnail/.test(rel)) small ??= pic
      else cover ??= pic
      continue
    }
    const url = address(href, base)
    if (!url) continue
    // A file wrapped in something else (a loan ticket, a page to buy from) isn't the file.
    if (FREE.test(rel) && !list(l.indirectAcquisition).length) {
      const format = formatOf(l['@_type'], url)
      if (format) files.push({ url, format, ...(Number(l['@_length']) > 0 ? { size: Number(l['@_length']) } : {}) })
    } else if (HELD.test(rel) || FREE.test(rel)) elsewhere ??= url
    else if (rel === 'alternate' && isAtom(l['@_type'])) more ??= url
    else if (rel === 'alternate' && typeName(l['@_type']) === 'text/html') elsewhere ??= url
  }
  const series = list(e.series)[0] ?? list(e.Series)[0]
  const seriesName = series && (typeof series === 'object' ? ((series['@_name'] as string) ?? textOf(series)) : String(series))
  return {
    id: textOf(e.id) ?? title,
    title,
    authors: list(e.author).map((a) => plain(typeof a === 'object' && a ? (a as Bag).name : a, 200)).filter((a): a is string => !!a),
    summary: plain(e.content) ?? plain(e.summary),
    language: textOf(e.language),
    publisher: textOf(e.publisher),
    published: textOf(e.issued) ?? textOf(e.published),
    ...(seriesName ? { series: { name: seriesName, position: series && typeof series === 'object' ? (series['@_position'] as string | undefined) : undefined } } : {}),
    subjects: list(e.category).map((c) => String(c['@_label'] ?? c['@_term'] ?? '')).filter(Boolean).slice(0, 12),
    cover: small ?? cover,
    files: sorted(files),
    ...(files.length ? {} : { elsewhere }),
    more
  }
}

function atomPage(feed: Bag, base: string): CataloguePage {
  const page: CataloguePage = { title: plain(feed.title, 300) ?? '', places: [], books: [], filters: [] }
  const groups = new Map<string, CataloguePage['filters'][number]>()
  for (const l of list(feed.link)) {
    const rel = String(l['@_rel'] ?? '')
    if (rel === 'search') {
      const raw = String(l['@_href'] ?? '')
      if (isAtom(l['@_type']) || raw.includes('{searchTerms')) page.search = { template: absolute(raw, base) }
      else page.search ??= { description: address(raw, base) }
      continue
    }
    const url = address(l['@_href'], base)
    if (!url) continue
    if (rel === 'next') page.next = url
    else if (rel === 'previous' || rel === 'prev') page.previous = url
    else if (rel === 'http://opds-spec.org/facet') {
      const name = String(l['@_facetGroup'] ?? '')
      const group = groups.get(name) ?? groups.set(name, { group: name, links: [] }).get(name)!
      group.links.push({ title: String(l['@_title'] ?? url), url, active: l['@_activeFacet'] === 'true', ...(Number(l['@_count']) > 0 ? { count: Number(l['@_count']) } : {}) })
    }
  }
  page.filters = [...groups.values()]
  const total = Number(textOf(feed.totalResults))
  if (total > 0) page.total = total
  for (const e of list(feed.entry)) {
    const links = list(e.link)
    const book = links.some((l) => /^http:\/\/opds-spec\.org\/acquisition/.test(String(l['@_rel'] ?? '')))
    const place = links.find((l) => isAtom(l['@_type']) && !/^(self|start|up|related)$/.test(String(l['@_rel'] ?? '')))
    if (!book && place && !/type=entry/.test(String(place['@_type']))) {
      const url = address(place['@_href'], base)
      const title = plain(e.title, 300)
      if (url && title) page.places.push({ title, url, about: plain(e.content, 300) ?? plain(e.summary, 300), ...(Number(place['@_count']) > 0 ? { count: Number(place['@_count']) } : {}) })
      continue
    }
    const b = atomBook(e, base)
    if (b) page.books.push(b)
  }
  return page
}

/** Makes an address with a {place} in it whole, without spoiling the braces. */
function absolute(template: string, base: string): string | undefined {
  const url = address(template.replace(/\{/g, '%7B').replace(/\}/g, '%7D'), base)
  return url?.replace(/%7B/gi, '{').replace(/%7D/gi, '}')
}

const wordOf = (v: unknown): string | undefined => {
  if (typeof v === 'string') return v.trim() || undefined
  // Names in several languages come as an object; any of them will do.
  if (v && typeof v === 'object' && !Array.isArray(v)) return wordOf((v as Bag).name ?? Object.values(v as Bag)[0])
  return undefined
}

function jsonBook(p: Bag, base: string): CatalogueBook | null {
  const m = (p.metadata ?? {}) as Bag
  const title = plain(wordOf(m.title), 500)
  if (!title) return null
  const files: CatalogueBook['files'] = []
  let elsewhere: string | undefined
  let more: string | undefined
  for (const l of list(p.links)) {
    const url = address(l.href, base)
    if (!url) continue
    const rels = list<string>(l.rel).map(String)
    const properties = (l.properties ?? {}) as Bag
    if (rels.some((r) => FREE.test(r)) && !list(properties.indirectAcquisition).length) {
      const format = formatOf(l.type, url)
      if (format) files.push({ url, format, ...(Number(l.size) > 0 ? { size: Number(l.size) } : {}) })
    } else if (rels.some((r) => HELD.test(r) || FREE.test(r))) elsewhere ??= url
    else if (rels.includes('self') && isJson(l.type)) more ??= url
  }
  const pictures = list(p.images).map((i) => ({ url: address(i.href, base), width: Number(i.width) || 0 })).filter((i) => i.url)
  const cover = pictures.sort((a, b) => (a.width || 1e6) - (b.width || 1e6)).find((i) => !i.width || i.width >= 150) ?? pictures.at(-1)
  const series = list(((m.belongsTo ?? {}) as Bag).series)[0]
  return {
    id: wordOf(m.identifier) ?? title,
    title,
    authors: list(m.author).map((a) => plain(wordOf(a), 200)).filter((a): a is string => !!a),
    summary: plain(m.description),
    language: wordOf(list(m.language)[0]),
    publisher: wordOf(list(m.publisher)[0]),
    published: wordOf(m.published),
    ...(series && wordOf(series) ? { series: { name: wordOf(series)!, position: typeof series === 'object' && series.position !== undefined ? String(series.position) : undefined } } : {}),
    subjects: list(m.subject).map((s) => wordOf(s)).filter((s): s is string => !!s).slice(0, 12),
    cover: cover?.url,
    files: sorted(files),
    ...(files.length ? {} : { elsewhere }),
    more
  }
}

function jsonPage(feed: Bag, base: string): CataloguePage {
  const m = (feed.metadata ?? {}) as Bag
  const page: CataloguePage = { title: wordOf(m.title) ?? '', places: [], books: [], filters: [] }
  if (Number(m.numberOfItems) > 0) page.total = Number(m.numberOfItems)
  for (const l of list(feed.links)) {
    const rels = list<string>(l.rel).map(String)
    if (rels.includes('search')) {
      const raw = String(l.href ?? '')
      page.search = { template: absolute(raw, base) }
      continue
    }
    const url = address(l.href, base)
    if (rels.includes('next')) page.next = url
    if (rels.includes('previous')) page.previous = url
  }
  const place = (l: Bag) => {
    const url = address(l.href, base)
    const title = wordOf(l.title)
    const n = Number(((l.properties ?? {}) as Bag).numberOfItems)
    if (url && title) page.places.push({ title, url, ...(n > 0 ? { count: n } : {}) })
  }
  const books = (v: unknown) => {
    for (const p of list(v)) {
      const b = jsonBook(p, base)
      if (b) page.books.push(b)
    }
  }
  list(feed.navigation).forEach(place)
  books(feed.publications)
  for (const g of list(feed.groups)) {
    // A group on a front page is a sample of a list of its own.
    const self = list(g.links).find((l) => list<string>(l.rel).includes('self'))
    const name = wordOf(((g.metadata ?? {}) as Bag).title)
    if (self && name && g.publications) place({ ...self, title: name })
    list(g.navigation).forEach(place)
    books(g.publications)
  }
  for (const f of list(feed.facets)) {
    const links = list(f.links).flatMap((l) => {
      const url = address(l.href, base)
      const title = wordOf(l.title)
      return url && title ? [{ title, url, active: list<string>(l.rel).includes('self') }] : []
    })
    if (links.length) page.filters.push({ group: wordOf(((f.metadata ?? {}) as Bag).title) ?? '', links })
  }
  return page
}

/** Reads a page of a catalogue. Throws when it isn't one. */
export function readCatalogue(body: string, url: string): CataloguePage {
  const text = body.replace(/^\uFEFF/, '').trimStart()
  if (text.startsWith('{')) {
    const json = JSON.parse(text) as Bag
    if (json.publications || json.navigation || json.groups) return jsonPage(json, url)
    // The page of one book.
    if (json.metadata && json.links) {
      const b = jsonBook(json, url)
      if (b) return { title: b.title, places: [], books: [b], filters: [] }
    }
  } else if (text.startsWith('<')) {
    const doc = xml.parse(text) as Bag
    if (doc.feed && typeof doc.feed === 'object') return atomPage(doc.feed as Bag, url)
    const b = doc.entry && typeof doc.entry === 'object' ? atomBook(doc.entry as Bag, url) : null
    if (b) return { title: b.title, places: [], books: [b], filters: [] }
  }
  throw new Error('not a catalogue')
}

/** The address template in a search description. */
export function searchTemplate(body: string, url: string): string | undefined {
  const doc = xml.parse(body) as { OpenSearchDescription?: Bag }
  const urls = list(doc.OpenSearchDescription?.Url)
  const best = urls.find((u) => isAtom(u['@_type']) && /acquisition|opds/.test(String(u['@_type']))) ?? urls.find((u) => isAtom(u['@_type'])) ?? urls.find((u) => isJson(u['@_type']))
  return best ? absolute(String(best['@_template'] ?? ''), url) : undefined
}

/** Puts words into a search template: the older {searchTerms}, and {?query} and its kin. */
export function fillSearch(template: string, words: string): string {
  return template
    .replace(/\{([?&])([^}]*)\}/g, (_, sign: string, names: string) => {
      const name = names.split(',').find((n) => /^(query|q|searchTerms)$/i.test(n.trim()))
      return name ? `${sign}${name.trim()}=${encodeURIComponent(words)}` : ''
    })
    .replace(/\{(searchTerms|query|q)\??\}/gi, encodeURIComponent(words))
    .replace(/\{startPage\??\}|\{startIndex\??\}/g, '1')
    .replace(/\{[^}]*\}/g, '')
}
