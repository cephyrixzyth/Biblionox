import type { MetadataCandidate, MetadataQuery, Plugin, PluginManifest } from '@biblionox/sdk'
import { getJson, plainText, score } from './meta-util.js'

export const manifest: PluginManifest = {
  id: 'builtin.mangaupdates',
  name: 'MangaUpdates',
  version: '1.0.0',
  sdk: 1,
  description: 'Manga, manhwa and manhua details from MangaUpdates, including authors, artists, publishers and genres. No sign-in needed.',
  provides: ['metadata-provider'],
  permissions: ['network'],
  metadataKinds: ['manga']
}

export interface MuRecord {
  series_id: number
  title?: string
  url?: string
  description?: string
  image?: { url?: { original?: string; thumb?: string } }
  type?: string
  year?: string
  genres?: { genre: string }[]
  associated?: { title: string }[]
  authors?: { name: string; type?: string }[]
  publishers?: { publisher_name: string; type?: string }[]
}

export function toCandidate(r: MuRecord, query: MetadataQuery): MetadataCandidate {
  const credits = (r.authors ?? []).map((a) => ({ name: a.name, role: a.type === 'Artist' ? 'artist' : 'writer' }))
  const writers = credits.filter((c) => c.role === 'writer').map((c) => c.name)
  const titles = [r.title, ...(r.associated ?? []).map((a) => a.title)].filter((x): x is string => !!x)
  let confidence = Math.max(0, ...titles.map((t) => score({ title: query.series ?? query.title, author: query.author }, t, credits.map((c) => c.name))))
  // Without authors (search results lack them) the author can't confirm the match.
  if (!credits.length && query.author) confidence = Math.min(confidence, 0.85)
  return {
    title: r.title ?? '',
    authors: writers,
    credits,
    description: plainText(r.description),
    publishedDate: r.year || undefined,
    publisher: r.publishers?.find((p) => p.type === 'English')?.publisher_name ?? r.publishers?.[0]?.publisher_name,
    language: r.type === 'Manhwa' ? 'ko' : r.type === 'Manhua' ? 'zh' : r.type === 'Manga' ? 'ja' : undefined,
    series: r.title ? [{ name: r.title }] : [],
    genres: (r.genres ?? []).map((g) => g.genre),
    subjects: (r.genres ?? []).map((g) => g.genre),
    coverUrl: r.image?.url?.original,
    rightToLeft: r.type === 'Manga' ? true : undefined,
    externalIds: { mangaupdates: String(r.series_id) },
    confidence
  }
}

export async function searchMangaUpdates(query: MetadataQuery, base = 'https://api.mangaupdates.com/v1'): Promise<MetadataCandidate[]> {
  if (query.kind && query.kind !== 'manga') return []
  const search = query.series ?? query.title
  if (!search) return []
  const found = await getJson<{ results?: { record: MuRecord }[] }>(
    `${base}/series/search`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ search, perpage: 10 }) },
    'MangaUpdates'
  )
  const list = (found.results ?? []).map((r) => toCandidate(r.record, query)).sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))
  // Search results carry no authors; fill them in for the best match.
  const best = list[0]
  if (best && (best.confidence ?? 0) >= 0.6) {
    try {
      const full = await getJson<MuRecord>(`${base}/series/${best.externalIds!.mangaupdates}`, {}, 'MangaUpdates')
      list[0] = toCandidate(full, query)
    } catch {
      // Keep the search result.
    }
  }
  return list.sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))
}

const plugin: Plugin = {
  register(api) {
    api.register('metadata-provider', { search: (query: MetadataQuery) => searchMangaUpdates(query) })
  }
}
export default plugin
