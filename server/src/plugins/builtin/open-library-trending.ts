import type { DiscoveryItem, DiscoveryQuery, Plugin, PluginManifest } from '@biblionox/sdk'
import { getJson, tidy } from './discovery-util.js'

export const manifest: PluginManifest = {
  id: 'builtin.open-library-trending',
  name: 'Open Library trending',
  version: '1.0.0',
  sdk: 1,
  description: 'What readers at Open Library looked at most this week, for the Popular right now row. Nothing about your library is sent.',
  provides: ['discovery'],
  permissions: ['network'],
  discoveryShelves: ['popular'],
  homepage: 'https://openlibrary.org/trending'
}

const BASE = 'https://openlibrary.org'

interface TrendingWork {
  key?: string
  title?: string
  author_name?: string[]
  cover_i?: number
}

export function trendingItem(w: TrendingWork): DiscoveryItem | null {
  if (!w.title || !/^\/works\/OL\d+W$/.test(w.key ?? '')) return null
  return {
    id: w.key!.slice('/works/'.length),
    title: w.title,
    authors: w.author_name?.slice(0, 3) ?? [],
    format: 'ebook',
    url: `${BASE}${w.key}`,
    coverUrl: w.cover_i && w.cover_i > 0 ? `https://covers.openlibrary.org/b/id/${w.cover_i}-M.jpg` : undefined,
    store: 'Open Library'
  }
}

const ask = (limit: number) => getJson<{ works?: TrendingWork[] }>(`${BASE}/trending/weekly.json?limit=${limit}`, {}, 'Open Library')

const plugin: Plugin = {
  register(api) {
    api.register('discovery', {
      async items(q: DiscoveryQuery): Promise<DiscoveryItem[]> {
        if (q.shelf !== 'popular') return []
        const body = await ask(Math.min(50, q.limit))
        return tidy((body.works ?? []).map(trendingItem).filter((i): i is DiscoveryItem => !!i)).slice(0, q.limit)
      },
      async test() {
        await ask(1)
        return { ok: true }
      }
    })
  }
}
export default plugin
