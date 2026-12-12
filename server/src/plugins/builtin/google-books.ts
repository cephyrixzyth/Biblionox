import type { MetadataCandidate, MetadataQuery, Plugin, PluginManifest } from '@biblionox/sdk'

export const manifest: PluginManifest = {
  id: 'builtin.google-books',
  name: 'Google Books',
  version: '1.0.0',
  sdk: 1,
  description: 'Book details and descriptions from Google Books. An API key is optional.',
  provides: ['metadata-provider'],
  permissions: ['network'],
  metadataKinds: ['book', 'audiobook'],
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
        const res = await fetch(`https://www.googleapis.com/books/v1/volumes?${params}`)
        if (!res.ok) throw new Error(`Google Books answered ${res.status}`)
        const body = (await res.json()) as { items?: Volume[] }
        return (body.items ?? []).map((v) => toCandidate(v, query)).sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))
      }
    })
  }
}
export default plugin
