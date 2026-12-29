import type { MetadataCandidate, MetadataQuery, Plugin, PluginManifest } from '@biblionox/sdk'
import { cleanDdc, cleanLcc } from '../../library/classification.js'

export const manifest: PluginManifest = {
  id: 'builtin.open-library',
  name: 'Open Library',
  version: '1.0.0',
  sdk: 1,
  description: 'Book details from Open Library: titles, authors, subjects, editions and covers.',
  provides: ['metadata-provider'],
  permissions: ['network'],
  metadataKinds: ['book', 'audiobook']
}

const BASE = 'https://openlibrary.org'

interface Doc {
  key?: string
  title?: string
  subtitle?: string
  author_name?: string[]
  first_publish_year?: number
  publisher?: string[]
  isbn?: string[]
  language?: string[]
  subject?: string[]
  cover_i?: number
  ddc?: string[]
  ddc_sort?: string
  lcc?: string[]
  lcc_sort?: string
}

export function toCandidate(doc: Doc, query: MetadataQuery): MetadataCandidate {
  const title = doc.title ?? ''
  const wantedTitle = query.title?.toLowerCase().trim()
  const wantedAuthor = query.author?.toLowerCase().trim()
  let confidence = 0.5
  if (wantedTitle && title.toLowerCase() === wantedTitle) confidence += 0.3
  if (wantedAuthor && doc.author_name?.some((a) => a.toLowerCase() === wantedAuthor)) confidence += 0.2
  if (query.isbn && doc.isbn?.includes(query.isbn)) confidence = 1
  return {
    title,
    subtitle: doc.subtitle,
    authors: doc.author_name,
    publisher: doc.publisher?.[0],
    publishedDate: doc.first_publish_year ? String(doc.first_publish_year) : undefined,
    language: doc.language?.[0],
    isbn: query.isbn && doc.isbn?.includes(query.isbn) ? query.isbn : doc.isbn?.[0],
    subjects: doc.subject?.slice(0, 10),
    ddc: cleanDdc(doc.ddc_sort ?? doc.ddc?.[0]),
    lcc: cleanLcc(doc.lcc_sort ?? doc.lcc?.[0]),
    coverUrl: doc.cover_i ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-L.jpg` : undefined,
    externalIds: doc.key ? { openlibrary: doc.key.replace('/works/', '') } : {},
    confidence: Math.min(1, confidence)
  }
}

const plugin: Plugin = {
  register(api) {
    api.register('metadata-provider', {
      async search(query: MetadataQuery): Promise<MetadataCandidate[]> {
        const params = new URLSearchParams({ limit: '10', fields: 'key,title,subtitle,author_name,first_publish_year,publisher,isbn,language,subject,cover_i,ddc,ddc_sort,lcc,lcc_sort' })
        if (query.isbn) params.set('isbn', query.isbn)
        else {
          if (query.title) params.set('title', query.title)
          if (query.author) params.set('author', query.author)
        }
        const res = await fetch(`${BASE}/search.json?${params}`, { headers: { 'User-Agent': 'Biblionox (self-hosted library)' }, signal: AbortSignal.timeout(20_000) })
        if (!res.ok) throw new Error(`Open Library answered ${res.status}`)
        const body = (await res.json()) as { docs?: Doc[] }
        return (body.docs ?? []).map((d) => toCandidate(d, query)).sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))
      }
    })
  }
}
export default plugin
