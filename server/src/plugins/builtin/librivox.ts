import type { DiscoveryItem, DiscoveryQuery, Plugin, PluginManifest } from '@biblionox/sdk'
import { getJson, tidy } from './discovery-util.js'

export const manifest: PluginManifest = {
  id: 'builtin.librivox',
  name: 'LibriVox',
  version: '1.0.0',
  sdk: 1,
  description: 'Free public-domain audiobooks read by volunteers, newest first, for the Free books row.',
  provides: ['discovery'],
  permissions: ['network'],
  discoveryShelves: ['free'],
  homepage: 'https://librivox.org'
}

interface Book {
  id: string
  title: string
  description?: string
  language?: string
  url_librivox?: string
  url_zip_file?: string
  totaltimesecs?: number
  coverart_jpg?: string
  coverart_thumbnail?: string
  authors?: { first_name?: string; last_name?: string }[]
}

const LANGS: Record<string, string> = { en: 'English', es: 'Spanish', fr: 'French', de: 'German', it: 'Italian', pt: 'Portuguese', nl: 'Dutch', ru: 'Russian', pl: 'Polish', ja: 'Japanese', zh: 'Chinese' }

export function toItem(b: Book): DiscoveryItem | null {
  if (!b.url_librivox) return null
  return {
    id: String(b.id),
    title: b.title.trim(),
    authors: (b.authors ?? []).map((a) => [a.first_name, a.last_name].filter(Boolean).join(' ')).filter(Boolean),
    format: 'audiobook',
    url: b.url_librivox,
    coverUrl: b.coverart_jpg || b.coverart_thumbnail || undefined,
    store: 'LibriVox',
    price: { amount: 0, currency: 'USD' },
    language: Object.entries(LANGS).find(([, name]) => name === b.language)?.[0],
    summary: b.description?.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 600),
    download: b.url_zip_file ? { url: b.url_zip_file, type: 'zip-mp3' } : undefined
  }
}

const plugin: Plugin = {
  register(api) {
    api.register('discovery', {
      async items(q: DiscoveryQuery): Promise<DiscoveryItem[]> {
        // Recordings finished in the last 60 days.
        const since = Math.floor(Date.now() / 1000) - 60 * 86_400
        const body = await getJson<{ books?: Book[] }>(`https://librivox.org/api/feed/audiobooks/?format=json&extended=1&limit=100&since=${since}`, {}, 'LibriVox')
        const wanted = new Set(q.languages)
        return tidy(
          (body.books ?? [])
            .sort((a, b) => Number(b.id) - Number(a.id))
            .map(toItem)
            .filter((i): i is DiscoveryItem => !!i && (!wanted.size || !i.language || wanted.has(i.language)))
        ).slice(0, q.limit)
      },
      async test() {
        await getJson('https://librivox.org/api/feed/audiobooks/?format=json&limit=1', {}, 'LibriVox')
        return { ok: true }
      }
    })
  }
}
export default plugin
