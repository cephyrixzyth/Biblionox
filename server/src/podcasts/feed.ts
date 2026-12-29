import { createHash } from 'node:crypto'
import { XMLParser } from 'fast-xml-parser'
import { APP_NAME } from '../meta.js'
import { assertPublicUrl } from '../net/guard.js'

/** Someone in a show or an episode. The role is in lower case, as the feed gives it. */
export interface FeedPerson {
  name: string
  role: string
  url: string | null
}

/** A page where people can support the show, with the show's own words for it. */
export interface FeedFunding {
  url: string
  text: string | null
}

/** What a feed says about the show. */
export interface FeedShow {
  title: string
  author?: string
  description?: string
  imageUrl?: string
  siteUrl?: string
  language?: string
  explicit: boolean
  categories: string[]
  people: FeedPerson[]
  funding: FeedFunding[]
  /** The show moved: the feed names its new address. */
  newFeedUrl?: string
}

/** What a feed says about one episode. */
export interface FeedEpisode {
  guid: string
  title: string
  description?: string
  publishedAt?: Date
  durationSec?: number
  season?: number
  episode?: number
  episodeType?: string
  enclosureUrl?: string
  enclosureType?: string
  enclosureSize?: number
  imageUrl?: string
  link?: string
  chaptersUrl?: string
  transcriptUrl?: string
  explicit: boolean
  people: FeedPerson[]
}

export interface ParsedFeed {
  show: FeedShow
  episodes: FeedEpisode[]
}

/** Largest feed read, in bytes. Long-running shows can list thousands of episodes. */
export const MAX_FEED_BYTES = 30 * 1024 * 1024
const FEED_TIMEOUT_MS = 30_000

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')

/**
 * The key one feed is stored under: the address without a trailing slash or a fragment. A private
 * feed is stored apart for each person, as what it holds is theirs alone.
 */
export function feedKey(url: string, ownerId?: string | null): string {
  const u = new URL(url)
  u.hash = ''
  return sha256(u.toString().replace(/\/$/, '') + (ownerId ? ` ${ownerId}` : ''))
}

/** Checks a feed address typed or pasted by someone. Accepts the podcast app link schemes too. */
export function cleanFeedUrl(input: unknown): string {
  let s = typeof input === 'string' ? input.trim() : ''
  s = s.replace(/^(itpc|pcast|feed|podcast):\/\//i, 'https://').replace(/^feed:/i, '')
  if (!/^https?:\/\//i.test(s)) throw Object.assign(new Error('Give the address of a podcast feed, starting with http:// or https://'), { name: 'BadInput' })
  try {
    return new URL(s).toString()
  } catch {
    throw Object.assign(new Error('That is not a web address'), { name: 'BadInput' })
  }
}

/** Reads RSS and Atom; serials are read with it too. */
export const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  processEntities: true,
  htmlEntities: true,
  isArray: (name) => ['item', 'entry', 'link', 'itunes:category', 'category', 'podcast:transcript', 'podcast:person', 'podcast:funding', 'enclosure'].includes(name)
})

export type Node = Record<string, unknown>

/** The text of an element, whether it came as a plain string or with attributes. */
export function text(v: unknown): string | undefined {
  if (v == null) return undefined
  if (Array.isArray(v)) return text(v[0])
  if (typeof v === 'string') return v.trim() || undefined
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (typeof v === 'object') return text((v as Node)['#text'])
  return undefined
}

export const attr = (v: unknown, name: string): string | undefined => {
  const node = Array.isArray(v) ? v[0] : v
  return node && typeof node === 'object' ? text((node as Node)[`@_${name}`]) : undefined
}

const int = (s: string | undefined) => {
  const n = s ? Number.parseInt(s, 10) : NaN
  return Number.isFinite(n) ? n : undefined
}

const yes = (s: string | undefined) => !!s && ['yes', 'true', 'explicit'].includes(s.toLowerCase())

/** "1:02:03", "62:03", "3723" or "3723.5" seconds. */
export function parseDuration(s: string | undefined): number | undefined {
  if (!s) return undefined
  const parts = s.trim().split(':')
  if (parts.length > 3 || parts.some((p) => !/^\d+(\.\d+)?$/.test(p))) return undefined
  const n = parts.reduce((total, p) => total * 60 + Number(p), 0)
  return n > 0 ? n : undefined
}

export function date(s: string | undefined): Date | undefined {
  if (!s) return undefined
  const d = new Date(s)
  if (!Number.isNaN(d.getTime())) return d
  // Some feeds write a time zone name the date parser doesn't know, such as "PDT" or "CEST".
  const loose = new Date(s.replace(/\s+[A-Z]{2,5}$/, ' GMT'))
  return Number.isNaN(loose.getTime()) ? undefined : loose
}

export function absolute(href: string | undefined, base: string): string | undefined {
  if (!href) return undefined
  try {
    const u = new URL(href, base)
    return /^https?:$/.test(u.protocol) ? u.toString() : undefined
  } catch {
    return undefined
  }
}

/** Strips tags from a short plain-text field (titles can carry HTML in some feeds). */
export const plain = (s: string | undefined) => s?.replace(/<[^>]*>/g, '').trim() || undefined

function people(node: Node, base: string): FeedPerson[] {
  const list = ((node['podcast:person'] as unknown[]) ?? []).flatMap((p) => {
    const name = plain(text(p))?.slice(0, 200)
    return name ? [{ name, role: (attr(p, 'role') ?? 'host').toLowerCase().slice(0, 60), url: absolute(attr(p, 'href'), base) ?? null }] : []
  })
  return list.slice(0, 50)
}

function funding(channel: Node, base: string): FeedFunding[] {
  const list = ((channel['podcast:funding'] as unknown[]) ?? []).flatMap((f) => {
    const url = absolute(attr(f, 'url'), base)
    return url ? [{ url, text: plain(text(f))?.slice(0, 200) ?? null }] : []
  })
  return list.slice(0, 10)
}

function categories(channel: Node): string[] {
  const out: string[] = []
  const walk = (list: unknown) => {
    for (const c of (Array.isArray(list) ? list : list ? [list] : []) as Node[]) {
      const name = attr(c, 'text')
      if (name && !out.includes(name)) out.push(name)
      walk(c['itunes:category'])
    }
  }
  walk(channel['itunes:category'])
  for (const c of (channel.category as unknown[]) ?? []) {
    const name = text(c)
    if (name && !out.includes(name)) out.push(name)
  }
  return out.slice(0, 20)
}

function rssEpisode(item: Node, base: string, showImage: string | undefined): FeedEpisode | null {
  const enclosures = (item.enclosure as Node[]) ?? []
  // Some feeds list a video and an audio copy; take the first audio one when there is a choice.
  const enclosure = enclosures.find((e) => /^audio\//i.test(attr(e, 'type') ?? '')) ?? enclosures[0]
  const enclosureUrl = absolute(attr(enclosure, 'url'), base)
  const title = plain(text(item.title)) ?? plain(text(item['itunes:title']))
  const guid = text(item.guid) ?? enclosureUrl ?? text((item.link as unknown[])?.[0])
  if (!guid || (!title && !enclosureUrl)) return null
  const transcripts = ((item['podcast:transcript'] as Node[]) ?? []).map((t) => ({ url: absolute(attr(t, 'url'), base), type: attr(t, 'type') ?? '' }))
  const transcript = transcripts.find((t) => /vtt|srt|subrip/i.test(t.type)) ?? transcripts[0]
  return {
    guid,
    title: (title ?? 'Untitled episode').slice(0, 500),
    description: text(item['content:encoded']) ?? text(item.description) ?? text(item['itunes:summary']),
    publishedAt: date(text(item.pubDate) ?? text(item['dc:date'])),
    durationSec: parseDuration(text(item['itunes:duration'])),
    season: int(text(item['itunes:season'])),
    episode: int(text(item['itunes:episode'])),
    episodeType: text(item['itunes:episodeType'])?.toLowerCase().slice(0, 20),
    enclosureUrl,
    enclosureType: attr(enclosure, 'type')?.slice(0, 100),
    enclosureSize: int(attr(enclosure, 'length')) || undefined,
    imageUrl: absolute(attr(item['itunes:image'], 'href'), base) ?? showImage,
    link: absolute(text((item.link as unknown[])?.[0]), base),
    chaptersUrl: absolute(attr(item['podcast:chapters'], 'url'), base),
    transcriptUrl: transcript?.url,
    explicit: yes(text(item['itunes:explicit'])),
    people: people(item, base)
  }
}

export function atomLink(entry: Node, rel: string): Node | undefined {
  return ((entry.link as Node[]) ?? []).find((l) => (attr(l, 'rel') ?? 'alternate') === rel)
}

function atomEpisode(entry: Node, base: string, showImage: string | undefined): FeedEpisode | null {
  const enclosure = atomLink(entry, 'enclosure')
  const enclosureUrl = absolute(attr(enclosure, 'href'), base)
  const guid = text(entry.id) ?? enclosureUrl
  if (!guid) return null
  return {
    guid,
    title: (plain(text(entry.title)) ?? 'Untitled episode').slice(0, 500),
    description: text(entry.content) ?? text(entry.summary),
    publishedAt: date(text(entry.published) ?? text(entry.updated)),
    durationSec: parseDuration(text(entry['itunes:duration'])),
    enclosureUrl,
    enclosureType: attr(enclosure, 'type'),
    enclosureSize: int(attr(enclosure, 'length')) || undefined,
    imageUrl: showImage,
    link: absolute(attr(atomLink(entry, 'alternate'), 'href'), base),
    explicit: false,
    people: people(entry, base)
  }
}

/** Reads an RSS 2.0 or Atom podcast feed. Episodes come newest first. */
export function parseFeed(xml: string, base: string): ParsedFeed {
  let doc: Node
  try {
    doc = parser.parse(xml) as Node
  } catch {
    throw new Error('The feed is not valid XML')
  }
  let show: FeedShow
  let episodes: FeedEpisode[]
  const rss = doc.rss as Node | undefined
  const channel = (rss?.channel ?? (doc['rdf:RDF'] as Node | undefined)?.channel) as Node | undefined
  if (channel) {
    const image = absolute(attr(channel['itunes:image'], 'href') ?? text((channel.image as Node | undefined)?.url), base)
    show = {
      title: (plain(text(channel.title)) ?? 'Untitled podcast').slice(0, 500),
      author: plain(text(channel['itunes:author']) ?? text((channel['itunes:owner'] as Node | undefined)?.['itunes:name']) ?? text(channel.managingEditor))?.slice(0, 500),
      description: text(channel.description) ?? text(channel['itunes:summary']),
      imageUrl: image,
      siteUrl: absolute(((channel.link as unknown[]) ?? []).map(text).find((l) => l && /^https?:/i.test(l)), base),
      language: text(channel.language)?.slice(0, 35),
      explicit: yes(text(channel['itunes:explicit'])),
      categories: categories(channel),
      people: people(channel, base),
      funding: funding(channel, base),
      newFeedUrl: absolute(text(channel['itunes:new-feed-url']), base)
    }
    const items = ((channel.item ?? (doc['rdf:RDF'] as Node | undefined)?.item) as Node[] | undefined) ?? []
    episodes = items.map((i) => rssEpisode(i, base, image)).filter((e): e is FeedEpisode => !!e)
  } else if (doc.feed) {
    const feed = doc.feed as Node
    const image = absolute(text(feed.logo) ?? text(feed.icon), base)
    show = {
      title: (plain(text(feed.title)) ?? 'Untitled podcast').slice(0, 500),
      author: text((feed.author as Node | undefined)?.name)?.slice(0, 500),
      description: text(feed.subtitle),
      imageUrl: image,
      siteUrl: absolute(attr(atomLink(feed, 'alternate'), 'href'), base),
      language: attr(feed, 'xml:lang'),
      explicit: false,
      categories: [],
      people: people(feed, base),
      funding: funding(feed, base)
    }
    episodes = ((feed.entry as Node[]) ?? []).map((e) => atomEpisode(e, base, image)).filter((e): e is FeedEpisode => !!e)
  } else {
    throw new Error('This is not a podcast feed (no RSS channel or Atom feed in it)')
  }
  // Only episodes with something to play; newest first, undated ones last.
  episodes = episodes.filter((e) => e.enclosureUrl)
  const seen = new Set<string>()
  episodes = episodes.filter((e) => !seen.has(e.guid) && !!seen.add(e.guid))
  episodes.sort((a, b) => (b.publishedAt?.getTime() ?? 0) - (a.publishedAt?.getTime() ?? 0))
  return { show, episodes }
}

export interface FetchedFeed {
  /** Null when the server said nothing changed since the last fetch. */
  xml: string | null
  /** The address the feed now lives at, after permanent redirects. */
  url: string
  movedPermanently: boolean
  etag?: string
  lastModified?: string
}

/** Fetches a feed, asking only for changes when the last fetch left an ETag or a date. */
export async function fetchFeed(url: string, cache: { etag?: string | null; lastModified?: string | null } = {}, signal?: AbortSignal, sign?: (url: string) => Record<string, string>): Promise<FetchedFeed> {
  let current = url
  let moved = false
  // Where the feed lives from now on: permanent redirects count until the first temporary one.
  let home = url
  let temporary = false
  for (let hop = 0; hop < 6; hop++) {
    const headers: Record<string, string> = {
      'User-Agent': `${APP_NAME} podcast fetcher`,
      Accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.5'
    }
    if (cache.etag) headers['If-None-Match'] = cache.etag
    if (cache.lastModified) headers['If-Modified-Since'] = cache.lastModified
    const timeout = AbortSignal.timeout(FEED_TIMEOUT_MS)
    let res: Response
    // Checked on every hop: a feed address, or a redirect from one, may not lead inside the home network.
    await assertPublicUrl(current)
    try {
      res = await fetch(current, { headers: { ...headers, ...sign?.(current) }, redirect: 'manual', signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
    } catch (err) {
      if (timeout.aborted) throw new Error('The feed took too long to answer', { cause: err })
      throw new Error(`The feed could not be reached (${(err as Error).message})`, { cause: err })
    }
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const to = res.headers.get('location')
      if (!to) throw new Error(`The feed answered ${res.status} without a new address`)
      current = new URL(to, current).toString()
      if (res.status !== 301 && res.status !== 308) temporary = true
      if (!temporary) {
        moved = true
        home = current
      }
      continue
    }
    if (res.status === 304) return { xml: null, url: home, movedPermanently: moved }
    if (res.status === 401 || res.status === 403) throw new Error(sign ? 'The feed did not accept that name and password' : 'This feed asks for a name and password')
    if (!res.ok) throw new Error(res.status === 404 || res.status === 410 ? `The feed is gone (${res.status})` : `The feed answered ${res.status}`)
    const length = Number(res.headers.get('content-length'))
    if (length > MAX_FEED_BYTES) throw new Error('The feed is larger than 30 MB')
    const body = new Uint8Array(await res.arrayBuffer())
    if (body.byteLength > MAX_FEED_BYTES) throw new Error('The feed is larger than 30 MB')
    return {
      xml: new TextDecoder().decode(body),
      url: home,
      movedPermanently: moved,
      etag: res.headers.get('etag') ?? undefined,
      lastModified: res.headers.get('last-modified') ?? undefined
    }
  }
  throw new Error('The feed redirected too many times')
}
