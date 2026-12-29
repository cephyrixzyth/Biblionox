import type { DiscoveryFormat, DiscoveryItem, DiscoveryQuery, DiscoveryShelf, Plugin, PluginManifest } from '@biblionox/sdk'
import { getText, guessFormat, parseFeed, pricesIn, saysFree, tidy, type FeedEntry } from './discovery-util.js'

export const manifest: PluginManifest = {
  id: 'builtin.deal-feeds',
  name: 'Deal feeds',
  version: '1.0.0',
  sdk: 1,
  description:
    'Any RSS or Atom feed of book deals or free books, such as a deals newsletter or blog you follow. Paste feed addresses separated by spaces or commas. Prices and "was" prices are read from each post.',
  provides: ['discovery'],
  permissions: ['network'],
  discoveryShelves: ['deals-digital', 'deals-print', 'free'],
  settings: {
    type: 'object',
    properties: {
      digital: { type: 'string', title: 'Ebook and audiobook deal feeds' },
      print: { type: 'string', title: 'Printed book deal feeds' },
      free: { type: 'string', title: 'Free book feeds' }
    }
  }
}

const FIELD: Record<DiscoveryShelf, string> = { 'deals-digital': 'digital', 'deals-print': 'print', free: 'free', popular: 'popular' }

export function feedUrls(raw: unknown): string[] {
  return String(raw ?? '')
    .split(/[\s,]+/)
    .map((u) => u.trim())
    .filter((u) => /^https?:\/\/\S+$/i.test(u))
    .slice(0, 20)
}

/** A feed post as a deal: the lowest price in the title is what it costs, the highest what it was. */
export function toItem(e: FeedEntry, shelf: DiscoveryShelf, host: string): DiscoveryItem | null {
  if (!e.title || !e.link) return null
  const fallback: DiscoveryFormat = shelf === 'deals-print' ? 'print' : 'ebook'
  const format = guessFormat(`${e.title} ${e.categories.join(' ')}`, fallback)
  const prices = pricesIn(e.title)
  const inSummary = prices.length ? [] : pricesIn(e.summary)
  const all = prices.length ? prices : inSummary
  const free = shelf === 'free' || (saysFree(e.title) && !all.some((p) => p.amount > 0))
  const now = free ? 0 : all.length ? Math.min(...all.map((p) => p.amount)) : undefined
  const was = all.length > 1 ? Math.max(...all.map((p) => p.amount)) : undefined
  const currency = all[0]?.currency ?? 'USD'
  // "Book Title by Some Author - $1.99" and similar: keep the title, take the author.
  const byline = /^(.+?)\s+by\s+([^,–—\-|:(]+?)(?:\s*[-–—|:(]|$)/i.exec(e.title)
  const title = (byline?.[1] ?? e.title.replace(/\s*[-–—|:(]\s*(\$|£|€|free).*$/i, '')).trim()
  return {
    id: e.id || e.link,
    title,
    authors: byline ? [byline[2].trim()] : e.authors,
    format,
    url: e.link,
    coverUrl: e.imageUrl,
    store: host,
    price: now !== undefined ? { amount: now, currency } : undefined,
    listPrice: was !== undefined && now !== undefined && was > now ? { amount: was, currency } : undefined,
    summary: e.summary
  }
}

const plugin: Plugin = {
  register(api) {
    api.register('discovery', {
      async items(q: DiscoveryQuery): Promise<DiscoveryItem[]> {
        const urls = feedUrls(api.settings()[FIELD[q.shelf]])
        const out: DiscoveryItem[] = []
        for (const url of urls) {
          try {
            const host = new URL(url).hostname.replace(/^www\./, '')
            out.push(...parseFeed(await getText(url, host)).map((e) => toItem(e, q.shelf, host)).filter((i): i is DiscoveryItem => !!i))
          } catch (err) {
            api.log('warn', `Feed ${url} failed: ${(err as Error).message}`)
          }
        }
        return tidy(out)
      },
      async test() {
        const s = api.settings()
        const urls = [...feedUrls(s.digital), ...feedUrls(s.print), ...feedUrls(s.free)]
        if (!urls.length) return { ok: false, message: 'Add at least one feed address' }
        for (const u of urls) parseFeed(await getText(u))
        return { ok: true }
      }
    })
  }
}
export default plugin
