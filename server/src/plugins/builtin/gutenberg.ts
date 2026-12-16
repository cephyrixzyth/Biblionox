import type { DiscoveryItem, DiscoveryQuery, Plugin, PluginManifest } from '@biblionox/sdk'
import { firstLast, getJson, tidy } from './discovery-util.js'

export const manifest: PluginManifest = {
  id: 'builtin.gutenberg',
  name: 'Project Gutenberg',
  version: '1.0.0',
  sdk: 1,
  description: 'Free public-domain ebooks from Project Gutenberg for the Free books row, ready to add to the library.',
  provides: ['discovery'],
  permissions: ['network'],
  discoveryShelves: ['free'],
  homepage: 'https://www.gutenberg.org'
}

interface Book {
  id: number
  title: string
  authors?: { name: string }[]
  languages?: string[]
  summaries?: string[]
  copyright?: boolean | null
  formats?: Record<string, string>
}

export function toItem(b: Book): DiscoveryItem | null {
  const epub = b.formats?.['application/epub+zip']
  if (!epub || b.copyright) return null
  return {
    id: String(b.id),
    title: b.title.replace(/\s*\$\s*/g, ': ').trim(),
    authors: (b.authors ?? []).map((a) => firstLast(a.name)),
    format: 'ebook',
    url: `https://www.gutenberg.org/ebooks/${b.id}`,
    coverUrl: b.formats?.['image/jpeg'],
    store: 'Project Gutenberg',
    price: { amount: 0, currency: 'USD' },
    language: b.languages?.[0],
    summary: b.summaries?.[0]?.slice(0, 600),
    download: { url: epub, type: 'epub' }
  }
}

const plugin: Plugin = {
  register(api) {
    api.register('discovery', {
      async items(q: DiscoveryQuery): Promise<DiscoveryItem[]> {
        const params = new URLSearchParams({ sort: 'popular', mime_type: 'application/epub' })
        if (q.languages.length) params.set('languages', q.languages.slice(0, 3).join(','))
        // The most popular books barely change, so a different page shows each day of the week.
        params.set('page', String((new Date().getUTCDay() % 5) + 1))
        const body = await getJson<{ results?: Book[] }>(`https://gutendex.com/books/?${params}`, {}, 'Project Gutenberg')
        return tidy((body.results ?? []).map(toItem).filter((i): i is DiscoveryItem => !!i)).slice(0, q.limit)
      },
      async test() {
        await getJson('https://gutendex.com/books/?ids=1342', {}, 'Project Gutenberg')
        return { ok: true }
      }
    })
  }
}
export default plugin
