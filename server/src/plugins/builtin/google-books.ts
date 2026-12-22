import type { DiscoveryItem, DiscoveryQuery, MetadataCandidate, MetadataQuery, Plugin, PluginManifest } from '@biblionox/sdk'
import { tidy } from './discovery-util.js'

export const manifest: PluginManifest = {
  id: 'builtin.google-books',
  name: 'Google Books',
  version: '1.1.0',
  sdk: 1,
  description:
    'Book details and descriptions from Google Books. With an API key it also finds discounted ebooks by authors in your library for the Digital deals row.',
  provides: ['metadata-provider', 'discovery'],
  permissions: ['network'],
  metadataKinds: ['book', 'audiobook'],
  discoveryShelves: ['deals-digital'],
  settings: { type: 'object', properties: { apiKey: { type: 'string', title: 'API key (optional)', secret: true } } }
}

interface Volume {
  id?: string
  volumeInfo?: {
    title?: string
    subtitle?: string
    authors?: string[]
    publisher?: string
    publishedDate?: string
    description?: string
    language?: string
    categories?: string[]
    industryIdentifiers?: { type: string; identifier: string }[]
    imageLinks?: { thumbnail?: string }
  }
  saleInfo?: {
    saleability?: string
    listPrice?: { amount?: number; currencyCode?: string }
    retailPrice?: { amount?: number; currencyCode?: string }
    buyLink?: string
  }
}

/** A volume on sale for less than its list price, as a deal. */
export function dealItem(v: Volume): DiscoveryItem | null {
  const sale = v.saleInfo
  const now = sale?.retailPrice?.amount
  const was = sale?.listPrice?.amount
  if (!v.id || sale?.saleability !== 'FOR_SALE' || typeof now !== 'number' || typeof was !== 'number' || !(was > now)) return null
  const info = v.volumeInfo ?? {}
  return {
    id: v.id,
    title: info.title ?? '',
    authors: info.authors ?? [],
    format: 'ebook',
    url: sale.buyLink ?? `https://books.google.com/books?id=${v.id}`,
    coverUrl: info.imageLinks?.thumbnail?.replace('http://', 'https://'),
    store: 'Google Play Books',
    price: { amount: now, currency: sale.retailPrice?.currencyCode ?? 'USD' },
    listPrice: { amount: was, currency: sale.listPrice?.currencyCode ?? 'USD' },
    language: info.language,
    summary: info.description?.slice(0, 600)
  }
}

export function toCandidate(v: Volume, query: MetadataQuery): MetadataCandidate {
  const info = v.volumeInfo ?? {}
  const isbn13 = info.industryIdentifiers?.find((i) => i.type === 'ISBN_13')?.identifier
  const isbn10 = info.industryIdentifiers?.find((i) => i.type === 'ISBN_10')?.identifier
  let confidence = 0.45
  if (query.title && info.title?.toLowerCase() === query.title.toLowerCase().trim()) confidence += 0.3
  if (query.author && info.authors?.some((a) => a.toLowerCase() === query.author!.toLowerCase().trim())) confidence += 0.2
  if (query.isbn && (isbn13 === query.isbn || isbn10 === query.isbn)) confidence = 1
  return {
    title: info.title ?? '',
    subtitle: info.subtitle,
    authors: info.authors,
    publisher: info.publisher,
    publishedDate: info.publishedDate,
    description: info.description,
    language: info.language,
    isbn: isbn13 ?? isbn10,
    subjects: info.categories,
    coverUrl: info.imageLinks?.thumbnail?.replace('http://', 'https://'),
    externalIds: v.id ? { googlebooks: v.id } : {},
    confidence: Math.min(1, confidence)
  }
}

const plugin: Plugin = {
  register(api) {
    api.register('metadata-provider', {
      async search(query: MetadataQuery): Promise<MetadataCandidate[]> {
        const terms = query.isbn
          ? `isbn:${query.isbn}`
          : [query.title && `intitle:${query.title}`, query.author && `inauthor:${query.author}`].filter(Boolean).join('+')
        if (!terms) return []
        const params = new URLSearchParams({ q: terms, maxResults: '10' })
        const key = api.settings().apiKey
        if (typeof key === 'string' && key) params.set('key', key)
        const res = await fetch(`https://www.googleapis.com/books/v1/volumes?${params}`, { signal: AbortSignal.timeout(20_000) })
        if (!res.ok) throw new Error(`Google Books answered ${res.status}`)
        const body = (await res.json()) as { items?: Volume[] }
        return (body.items ?? []).map((v) => toCandidate(v, query)).sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))
      }
    })
    api.register('discovery', {
      async items(q: DiscoveryQuery): Promise<DiscoveryItem[]> {
        // Without a key Google shares one small daily allowance among everyone, so deals need one.
        const key = api.settings().apiKey
        if (q.shelf !== 'deals-digital' || typeof key !== 'string' || !key) return []
        const out: DiscoveryItem[] = []
        for (const author of q.authors.slice(0, 15)) {
          const params = new URLSearchParams({ q: `inauthor:"${author}"`, filter: 'paid-ebooks', country: q.country, maxResults: '40', key })
          const res = await fetch(`https://www.googleapis.com/books/v1/volumes?${params}`, { signal: AbortSignal.timeout(20_000) })
          if (!res.ok) {
            api.log('warn', `Deal search for ${author} failed: Google Books answered ${res.status}`)
            continue
          }
          const body = (await res.json()) as { items?: Volume[] }
          out.push(...(body.items ?? []).map(dealItem).filter((i): i is DiscoveryItem => !!i))
        }
        return tidy(out)
      },
      async test() {
        const key = api.settings().apiKey
        if (typeof key !== 'string' || !key) return { ok: false, message: 'Deals need an API key' }
        const res = await fetch(`https://www.googleapis.com/books/v1/volumes?q=isbn:9780141439518&key=${encodeURIComponent(key)}`, { signal: AbortSignal.timeout(20_000) })
        return res.ok ? { ok: true } : { ok: false, message: `Google Books answered ${res.status}` }
      }
    })
  }
}
export default plugin
