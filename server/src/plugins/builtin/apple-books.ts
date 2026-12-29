import type { DiscoveryItem, DiscoveryQuery, Plugin, PluginManifest } from '@biblionox/sdk'
import { getJson, tidy } from './discovery-util.js'

export const manifest: PluginManifest = {
  id: 'builtin.apple-books',
  name: 'Apple Books',
  version: '1.0.0',
  sdk: 1,
  description:
    "Apple Books' charts of best-selling and top free ebooks for the Popular right now and Free books rows, and ebook prices for authors in your library. Biblionox remembers each price, so a big drop shows up in the Digital deals row.",
  provides: ['discovery'],
  permissions: ['network'],
  discoveryShelves: ['free', 'deals-digital', 'popular'],
  settings: {
    type: 'object',
    properties: {
      authors: { type: 'number', title: 'How many of your most-read authors to check for deals', default: 12 }
    }
  },
  homepage: 'https://www.apple.com/apple-books/'
}

interface ChartEntry {
  id: string
  name: string
  artistName?: string
  artworkUrl100?: string
  url?: string
  contentAdvisoryRating?: string
}

interface SearchResult {
  trackId?: number
  trackName?: string
  artistName?: string
  price?: number
  currency?: string
  trackViewUrl?: string
  artworkUrl100?: string
  description?: string
  kind?: string
  contentAdvisoryRating?: string
}

/** Chart covers come at 100 px; the same address gives a larger one. */
const bigger = (u: string | undefined) => u?.replace(/\/\d+x\d+bb\.(png|jpg)$/, '/400x600bb.$1')

export function chartItem(e: ChartEntry, free = true): DiscoveryItem {
  return {
    id: e.id,
    title: e.name,
    authors: e.artistName ? [e.artistName] : [],
    format: 'ebook',
    url: e.url ?? `https://books.apple.com/book/id${e.id}`,
    coverUrl: bigger(e.artworkUrl100),
    store: 'Apple Books',
    ...(free ? { price: { amount: 0, currency: 'USD' } } : {}),
    // Apple spells it both ways.
    adult: /explict|explicit/i.test(e.contentAdvisoryRating ?? '')
  }
}

export function searchItem(r: SearchResult): DiscoveryItem | null {
  if (!r.trackId || !r.trackName || typeof r.price !== 'number' || !r.trackViewUrl) return null
  return {
    id: String(r.trackId),
    title: r.trackName,
    authors: r.artistName ? [r.artistName] : [],
    format: 'ebook',
    url: r.trackViewUrl,
    coverUrl: bigger(r.artworkUrl100),
    store: 'Apple Books',
    price: { amount: r.price, currency: r.currency ?? 'USD' },
    summary: r.description?.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 600),
    adult: /explict|explicit/i.test(r.contentAdvisoryRating ?? '')
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const plugin: Plugin = {
  register(api) {
    api.register('discovery', {
      async items(q: DiscoveryQuery): Promise<DiscoveryItem[]> {
        const country = q.country.toLowerCase()
        if (q.shelf === 'free' || q.shelf === 'popular') {
          const free = q.shelf === 'free'
          const body = await getJson<{ feed?: { results?: ChartEntry[] } }>(
            `https://rss.marketingtools.apple.com/api/v2/${country}/books/${free ? 'top-free' : 'top-paid'}/${Math.min(50, Math.max(10, q.limit))}/books.json`,
            {},
            'Apple Books'
          )
          return tidy((body.feed?.results ?? []).map((e) => chartItem(e, free))).slice(0, q.limit)
        }
        if (q.shelf !== 'deals-digital') return []
        // Prices for books by the library's authors. The server keeps each price it has seen and
        // only shows a book when it costs far less than before.
        const howMany = Math.min(30, Math.max(1, Number(api.settings().authors) || 12))
        const out: DiscoveryItem[] = []
        for (const author of q.authors.slice(0, howMany)) {
          const params = new URLSearchParams({ term: author, entity: 'ebook', attribute: 'authorTerm', country, limit: '25' })
          try {
            const body = await getJson<{ results?: SearchResult[] }>(`https://itunes.apple.com/search?${params}`, {}, 'Apple Books')
            out.push(...(body.results ?? []).map(searchItem).filter((i): i is DiscoveryItem => !!i))
          } catch (err) {
            api.log('warn', `Price check for ${author} failed: ${(err as Error).message}`)
          }
          // The search allows about 20 calls a minute.
          await sleep(1500)
        }
        return tidy(out)
      },
      async test() {
        await getJson('https://rss.marketingtools.apple.com/api/v2/us/books/top-free/10/books.json', {}, 'Apple Books')
        return { ok: true }
      }
    })
  }
}
export default plugin
