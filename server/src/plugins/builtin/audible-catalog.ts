import type { MetadataCandidate, MetadataQuery, Plugin, PluginManifest } from '@biblionox/sdk'
import { getJson, plainText, score } from './meta-util.js'

export const manifest: PluginManifest = {
  id: 'builtin.audible-catalog',
  name: 'Audible catalogue',
  version: '1.0.0',
  sdk: 1,
  description: 'Audiobook details from the public Audible catalogue: narrators, running time, series order and covers, with chapter times from Audnexus. No sign-in needed.',
  provides: ['metadata-provider'],
  permissions: ['network'],
  metadataKinds: ['audiobook'],
  settings: {
    type: 'object',
    properties: {
      region: { type: 'string', title: 'Catalogue region (us, uk, ca, au, de, fr, it, es, jp, in)', default: 'us' },
      chapters: { type: 'boolean', title: 'Fetch chapter times for the best match', default: true }
    }
  }
}

export const DOMAINS: Record<string, string> = {
  us: 'com',
  uk: 'co.uk',
  ca: 'ca',
  au: 'com.au',
  de: 'de',
  fr: 'fr',
  it: 'it',
  es: 'es',
  jp: 'co.jp',
  in: 'in',
  br: 'com.br'
}

const GROUPS = 'contributors,product_desc,product_extended_attrs,product_attrs,media,series,category_ladders'

export interface Product {
  asin?: string
  title?: string
  subtitle?: string
  authors?: { name?: string }[]
  narrators?: { name?: string }[]
  publisher_name?: string
  release_date?: string
  issue_date?: string
  runtime_length_min?: number
  language?: string
  product_images?: Record<string, string>
  series?: { title?: string; sequence?: string; asin?: string }[]
  publisher_summary?: string
  merchandising_summary?: string
  isbn?: string
  format_type?: string
  category_ladders?: { ladder?: { name?: string }[] }[]
}

interface Chapters {
  chapters?: { lengthMs: number; startOffsetMs: number; title: string }[]
  runtimeLengthMs?: number
}

const LANGUAGES: Record<string, string> = { english: 'en', german: 'de', french: 'fr', spanish: 'es', italian: 'it', japanese: 'ja', portuguese: 'pt', dutch: 'nl' }

export function toCandidate(p: Product, query: MetadataQuery): MetadataCandidate {
  const authors = (p.authors ?? []).map((a) => a.name).filter((n): n is string => !!n)
  const narrators = (p.narrators ?? []).map((a) => a.name).filter((n): n is string => !!n)
  let confidence = score(query, p.title, authors)
  if (query.asin && p.asin && query.asin.toUpperCase() === p.asin.toUpperCase()) confidence = 1
  if (query.isbn && p.isbn && query.isbn.replace(/-/g, '') === p.isbn.replace(/-/g, '')) confidence = 1
  const images = p.product_images ?? {}
  const biggest = Object.keys(images).sort((a, b) => Number(b) - Number(a))[0]
  const genres = [...new Set((p.category_ladders ?? []).flatMap((l) => (l.ladder ?? []).map((x) => x.name).filter((n): n is string => !!n)))]
  return {
    title: p.title ?? '',
    subtitle: p.subtitle,
    authors,
    narrators,
    description: plainText(p.publisher_summary ?? p.merchandising_summary),
    publisher: p.publisher_name,
    publishedDate: p.release_date ?? p.issue_date,
    language: p.language ? (LANGUAGES[p.language.toLowerCase()] ?? p.language) : undefined,
    isbn: p.isbn,
    asin: p.asin,
    series: (p.series ?? []).filter((s) => s.title).map((s) => ({ name: s.title!, position: s.sequence || undefined })),
    subjects: genres.slice(0, 10),
    genres: genres.slice(0, 10),
    coverUrl: biggest ? images[biggest].replace(/\._[^.]+_\./, '.') : undefined,
    durationSec: p.runtime_length_min ? p.runtime_length_min * 60 : undefined,
    externalIds: p.asin ? { asin: p.asin } : {},
    confidence
  }
}

export function chaptersFrom(c: Chapters): MetadataCandidate['chapters'] {
  return (c.chapters ?? []).map((ch) => ({ title: ch.title, startSec: ch.startOffsetMs / 1000, durationSec: ch.lengthMs / 1000 }))
}

export interface Endpoints {
  catalog?: string
  audnexus?: string
}

/** Searches the catalogue. Exported with endpoint overrides so tests can use a stand-in. */
export async function searchCatalog(query: MetadataQuery, settings: Record<string, unknown>, endpoints: Endpoints = {}): Promise<MetadataCandidate[]> {
  if (query.kind && query.kind !== 'audiobook') return []
  const region = String(settings.region ?? 'us').toLowerCase()
  const domain = DOMAINS[region] ?? 'com'
  const base = endpoints.catalog ?? `https://api.audible.${domain}`
  let products: Product[] = []
  if (query.asin) {
    const one = await getJson<{ product?: Product }>(`${base}/1.0/catalog/products/${encodeURIComponent(query.asin)}?response_groups=${GROUPS}`, {}, 'The Audible catalogue').catch(() => ({ product: undefined }))
    if (one.product?.title) products = [one.product]
  }
  if (!products.length) {
    const params = new URLSearchParams({ num_results: '10', products_sort_by: 'Relevance', response_groups: GROUPS })
    if (query.isbn && !query.title) params.set('keywords', query.isbn)
    if (query.title) params.set('title', query.title)
    if (query.author) params.set('author', query.author)
    if (![...params.keys()].some((k) => ['keywords', 'title', 'author'].includes(k))) return []
    products = (await getJson<{ products?: Product[] }>(`${base}/1.0/catalog/products?${params}`, {}, 'The Audible catalogue')).products ?? []
  }
  const found = products.filter((p) => p.title).map((p) => toCandidate(p, query)).sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))
  const best = found[0]
  if (best?.asin && settings.chapters !== false && (best.confidence ?? 0) >= 0.8) {
    const nexus = endpoints.audnexus ?? 'https://api.audnex.us'
    try {
      const ch = await getJson<Chapters>(`${nexus}/books/${encodeURIComponent(best.asin)}/chapters?region=${region}`, {}, 'Audnexus')
      const list = chaptersFrom(ch)
      if (list?.length) best.chapters = list
      if (!best.durationSec && ch.runtimeLengthMs) best.durationSec = ch.runtimeLengthMs / 1000
    } catch {
      // Chapters are a bonus; a missing title on Audnexus shouldn't lose the match.
    }
  }
  return found
}

let settings: () => Record<string, unknown> = () => ({})

const plugin: Plugin = {
  register(api) {
    settings = () => api.settings()
    api.register('metadata-provider', {
      search: (query: MetadataQuery) => searchCatalog(query, settings())
    })
  }
}
export default plugin
