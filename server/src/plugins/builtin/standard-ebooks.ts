import type { DiscoveryItem, DiscoveryQuery, Plugin, PluginManifest } from '@biblionox/sdk'
import { getText, parseFeed, tidy, type FeedEntry } from './discovery-util.js'

export const manifest: PluginManifest = {
  id: 'builtin.standard-ebooks',
  name: 'Standard Ebooks',
  version: '1.0.0',
  sdk: 1,
  description: 'Newly released, carefully produced public-domain ebooks from Standard Ebooks for the Free books row.',
  provides: ['discovery'],
  permissions: ['network'],
  discoveryShelves: ['free'],
  homepage: 'https://standardebooks.org'
}

const FEED = 'https://standardebooks.org/feeds/atom/new-releases'

export function toItem(e: FeedEntry): DiscoveryItem | null {
  const epubs = e.enclosures.filter((x) => x.type === 'application/epub+zip')
  // The first EPUB is the one that works in the most reading apps.
  const epub = epubs.find((x) => /compatible/i.test(x.title ?? '')) ?? epubs[0]
  if (!epub) return null
  return {
    id: e.id,
    title: e.title,
    authors: e.authors,
    format: 'ebook',
    url: e.link || e.id,
    coverUrl: e.imageUrl,
    store: 'Standard Ebooks',
    price: { amount: 0, currency: 'USD' },
    language: 'en',
    summary: e.summary,
    download: { url: epub.url, type: 'epub', size: epub.length }
  }
}

const plugin: Plugin = {
  register(api) {
    api.register('discovery', {
      async items(q: DiscoveryQuery): Promise<DiscoveryItem[]> {
        // All of its books are in English.
        if (q.languages.length && !q.languages.includes('en')) return []
        const entries = parseFeed(await getText(FEED, 'Standard Ebooks'))
        return tidy(entries.map(toItem).filter((i): i is DiscoveryItem => !!i)).slice(0, q.limit)
      },
      async test() {
        parseFeed(await getText(FEED, 'Standard Ebooks'))
        return { ok: true }
      }
    })
  }
}
export default plugin
