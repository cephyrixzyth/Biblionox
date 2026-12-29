import { XMLParser } from 'fast-xml-parser'

/** Book metadata as a metadata.opf sidecar carries it. */
export interface OpfData {
  title?: string
  sortTitle?: string
  authors: string[]
  description?: string
  publisher?: string
  date?: string
  language?: string
  subjects: string[]
  identifiers: Record<string, string>
  series?: string
  seriesIndex?: string
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  removeNSPrefix: true,
  textNodeName: '#text',
  isArray: (name) => ['creator', 'subject', 'identifier', 'meta', 'language', 'title', 'date', 'publisher', 'description'].includes(name)
})

type Node = string | number | { '#text'?: string | number; [k: string]: unknown }
const text = (n: Node | undefined): string | undefined => {
  if (n == null) return undefined
  if (typeof n === 'string' || typeof n === 'number') return String(n).trim() || undefined
  return n['#text'] != null ? String(n['#text']).trim() || undefined : undefined
}
const attr = (n: Node | undefined, name: string): string | undefined =>
  n && typeof n === 'object' && n[`@${name}`] != null ? String(n[`@${name}`]) : undefined

/** Reads an OPF package document (EPUB 2 or 3, or a calibre sidecar). */
export function parseOpf(xml: string): OpfData {
  const doc = parser.parse(xml) as { package?: { metadata?: Record<string, Node[]> } }
  const md = doc.package?.metadata ?? {}
  const metas = (md.meta ?? []) as Node[]
  const metaByName = (name: string) => metas.find((m) => attr(m, 'name') === name)
  const creators = (md.creator ?? []) as Node[]
  const authors = creators
    .filter((c) => {
      const role = attr(c, 'role')
      if (role) return role === 'aut'
      // EPUB 3 puts the role in a refining meta.
      const id = attr(c, 'id')
      const refine = id ? metas.find((m) => attr(m, 'refines') === `#${id}` && attr(m, 'property') === 'role') : undefined
      return !refine || text(refine) === 'aut'
    })
    .map(text)
    .filter((s): s is string => !!s)
  const identifiers: Record<string, string> = {}
  for (const i of (md.identifier ?? []) as Node[]) {
    const value = text(i)
    if (!value) continue
    let scheme = (attr(i, 'scheme') ?? '').toLowerCase()
    let v = value
    const prefixed = /^urn:(isbn|uuid):(.+)$/i.exec(value) ?? /^(isbn|asin|amazon|goodreads|google|uuid|ddc|dewey|lcc):(.+)$/i.exec(value)
    if (!scheme && prefixed) [scheme, v] = [prefixed[1].toLowerCase(), prefixed[2]]
    if (scheme && !identifiers[scheme]) identifiers[scheme] = v
  }
  const seriesMeta = metaByName('calibre:series')
  const indexMeta = metaByName('calibre:series_index')
  const collection = metas.find((m) => attr(m, 'property') === 'belongs-to-collection')
  const collectionId = collection ? attr(collection, 'id') : undefined
  const position = collectionId ? metas.find((m) => attr(m, 'refines') === `#${collectionId}` && attr(m, 'property') === 'group-position') : undefined
  return {
    title: text(((md.title ?? []) as Node[])[0]),
    sortTitle: attr(metaByName('calibre:title_sort'), 'content'),
    authors,
    description: text(((md.description ?? []) as Node[])[0]),
    publisher: text(((md.publisher ?? []) as Node[])[0]),
    date: text(((md.date ?? []) as Node[])[0]),
    language: text(((md.language ?? []) as Node[])[0]),
    subjects: ((md.subject ?? []) as Node[]).map(text).filter((s): s is string => !!s),
    identifiers,
    series: attr(seriesMeta, 'content') ?? text(collection),
    seriesIndex: attr(indexMeta, 'content') ?? text(position)
  }
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

/** Writes a metadata.opf sidecar that calibre and most library tools read. */
export function buildOpf(d: OpfData & { uuid?: string }): string {
  const lines: string[] = []
  const el = (tag: string, value: string | undefined, attrs = '') => {
    if (value) lines.push(`    <${tag}${attrs}>${esc(value)}</${tag}>`)
  }
  if (d.uuid) el('dc:identifier', d.uuid, ' opf:scheme="uuid" id="uuid_id"')
  for (const [scheme, value] of Object.entries(d.identifiers)) if (scheme !== 'uuid') el('dc:identifier', value, ` opf:scheme="${esc(scheme.toUpperCase())}"`)
  el('dc:title', d.title)
  for (const a of d.authors) el('dc:creator', a, ' opf:role="aut"')
  el('dc:description', d.description)
  el('dc:publisher', d.publisher)
  el('dc:date', d.date)
  el('dc:language', d.language)
  for (const s of d.subjects) el('dc:subject', s)
  const meta = (name: string, content: string | undefined) => {
    if (content) lines.push(`    <meta name="${name}" content="${esc(content)}"/>`)
  }
  meta('calibre:series', d.series)
  meta('calibre:series_index', d.series ? (d.seriesIndex ?? '1') : undefined)
  meta('calibre:title_sort', d.sortTitle)
  return `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="uuid_id" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
${lines.join('\n')}
  </metadata>
</package>
`
}
