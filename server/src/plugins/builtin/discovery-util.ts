import { XMLParser } from 'fast-xml-parser'
import type { DiscoveryFormat, DiscoveryItem, Money } from '@biblionox/sdk'

/** Helpers the built-in discovery plugins share. */

export const USER_AGENT = 'Biblionox (self-hosted library)'

export async function getJson<T>(url: string, init: RequestInit = {}, what = 'The site'): Promise<T> {
  const res = await fetch(url, { ...init, headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...(init.headers ?? {}) } })
  if (!res.ok) throw new Error(`${what} answered ${res.status}`)
  return (await res.json()) as T
}

export async function getText(url: string, what = 'The site'): Promise<string> {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } })
  if (!res.ok) throw new Error(`${what} answered ${res.status}`)
  return res.text()
}

/** "Austen, Jane" becomes "Jane Austen". */
export function firstLast(name: string): string {
  const m = /^([^,]+),\s*([^,]+)$/.exec(name.trim())
  return m ? `${m[2]} ${m[1]}` : name.trim()
}

const SYMBOLS: Record<string, string> = { $: 'USD', '£': 'GBP', '€': 'EUR', '¥': 'JPY', '₹': 'INR' }

/** Prices written in text, such as "$2.99", "£0.99" or "EUR 4,99", in the order they appear. */
export function pricesIn(text: string, fallbackCurrency = 'USD'): Money[] {
  const out: Money[] = []
  const re = /(?:(US\$|CA\$|A\$|C\$|AU\$|NZ\$|[$£€¥₹])\s?(\d{1,5}(?:[.,]\d{2})?)|(\d{1,5}(?:[.,]\d{2})?)\s?(€|EUR|USD|GBP))/gi
  for (const m of text.matchAll(re)) {
    const symbol = m[1] ?? m[4] ?? ''
    const raw = m[2] ?? m[3] ?? ''
    const amount = Number(raw.replace(',', '.'))
    if (!Number.isFinite(amount)) continue
    let currency = SYMBOLS[symbol] ?? symbol.toUpperCase()
    if (/^(CA|C)\$$/i.test(symbol)) currency = 'CAD'
    else if (/^(A|AU)\$$/i.test(symbol)) currency = 'AUD'
    else if (/^NZ\$$/i.test(symbol)) currency = 'NZD'
    else if (/^US\$$/i.test(symbol)) currency = 'USD'
    if (!currency || currency === '$') currency = fallbackCurrency
    out.push({ amount, currency })
  }
  return out
}

/** True for words that mean the book costs nothing. */
export const saysFree = (text: string) => /\b(free|\$0(\.00)?|0[.,]00)\b/i.test(text)

/** Guesses the format from a title or category: audiobook, print or ebook. */
export function guessFormat(text: string, fallback: DiscoveryFormat): DiscoveryFormat {
  if (/\baudio ?books?\b|\baudible\b|\bunabridged\b|\bnarrated\b/i.test(text)) return 'audiobook'
  if (/\bhardcover\b|\bhardback\b|\bpaperback\b|\bboxed set\b|\bbox set\b/i.test(text)) return 'print'
  if (/\bkindle\b|\bebooks?\b|\be-books?\b|\bepub\b/i.test(text)) return 'ebook'
  if (/\bcomics?\b|\bmanga\b|\bgraphic novels?\b/i.test(text)) return 'comic'
  return fallback
}

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', textNodeName: '#text', removeNSPrefix: false })
const list = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v])
const text = (v: unknown): string => {
  if (v === undefined || v === null) return ''
  if (typeof v === 'object') return String((v as Record<string, unknown>)['#text'] ?? '')
  return String(v)
}
const stripTags = (s: string) => s.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()

/** One entry of an RSS or Atom feed, flattened. */
export interface FeedEntry {
  id: string
  title: string
  link: string
  summary: string
  authors: string[]
  imageUrl?: string
  categories: string[]
  published?: string
  enclosures: { url: string; type: string; length?: number; title?: string }[]
}

/** Reads an RSS 2.0 or Atom feed. */
export function parseFeed(xml: string): FeedEntry[] {
  const doc = parser.parse(xml) as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  const entries: FeedEntry[] = []
  if (doc.feed) {
    for (const e of list(doc.feed.entry)) {
      const links = list(e.link) as Record<string, string>[]
      const alt = links.find((l) => !l['@rel'] || l['@rel'] === 'alternate')?.['@href'] ?? links[0]?.['@href'] ?? ''
      const thumb = list(e['media:thumbnail'])[0] as Record<string, string> | undefined
      entries.push({
        id: text(e.id) || alt,
        title: stripTags(text(e.title)),
        link: alt,
        summary: stripTags(text(e.summary) || text(e.content)).slice(0, 600),
        authors: list(e.author).map((a: Record<string, unknown>) => text(a.name)).filter(Boolean),
        imageUrl: thumb?.['@url'],
        categories: list(e.category).map((c: Record<string, string>) => c['@term'] ?? '').filter(Boolean),
        published: text(e.published) || text(e.updated) || undefined,
        enclosures: links
          .filter((l) => l['@rel'] === 'enclosure' || l['@rel'] === 'http://opds-spec.org/acquisition' || l['@rel'] === 'http://opds-spec.org/acquisition/open-access')
          .map((l) => ({ url: l['@href'], type: l['@type'] ?? '', length: l['@length'] ? Number(l['@length']) : undefined, title: l['@title'] }))
      })
    }
    return entries
  }
  const channel = doc.rss?.channel ?? doc['rdf:RDF']
  for (const e of list(channel?.item)) {
    const html = text(e['content:encoded']) || text(e.description)
    const media = (list(e['media:content'])[0] ?? list(e['media:thumbnail'])[0]) as Record<string, string> | undefined
    const enclosure = list(e.enclosure) as Record<string, string>[]
    const img = /<img[^>]+src=["']([^"']+)["']/i.exec(html)?.[1]
    entries.push({
      id: text(e.guid) || text(e.link),
      title: stripTags(text(e.title)),
      link: text(e.link),
      summary: stripTags(html).slice(0, 600),
      authors: [text(e['dc:creator']) || text(e.author)].filter(Boolean),
      imageUrl: media?.['@url'] ?? enclosure.find((x) => x['@type']?.startsWith('image/'))?.['@url'] ?? img,
      categories: list(e.category).map(text).filter(Boolean),
      published: text(e.pubDate) || text(e['dc:date']) || undefined,
      enclosures: enclosure.map((x) => ({ url: x['@url'], type: x['@type'] ?? '', length: x['@length'] ? Number(x['@length']) : undefined }))
    })
  }
  return entries
}

/** Only http(s) links are kept, so a feed can't hand out javascript: or file: links. */
export const webUrl = (u: string | undefined): string | undefined => (u && /^https?:\/\//i.test(u) ? u : undefined)

/** Drops items without a title or a web link. */
export function tidy(items: DiscoveryItem[]): DiscoveryItem[] {
  return items
    .filter((i) => i.title && webUrl(i.url))
    .map((i) => ({ ...i, coverUrl: webUrl(i.coverUrl), download: i.download && webUrl(i.download.url) ? i.download : undefined }))
}
