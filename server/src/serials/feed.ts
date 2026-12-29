import { absolute, atomLink, attr, date, parser, plain, sha256, text, type Node } from '../podcasts/feed.js'

export interface FeedChapter {
  key: string
  title: string
  link?: string
  publishedAt?: Date
  /** What the feed carries of it, as HTML. */
  html?: string
}

export interface SerialFeed {
  title: string
  author?: string
  description?: string
  siteUrl?: string
  imageUrl?: string
  language?: string
  /** As the feed lists them, usually newest first. */
  chapters: FeedChapter[]
  /** Where the feed says its older entries are. */
  older?: string
  /** WordPress gives older entries with ?paged=2 and on. */
  paged: boolean
}

const longest = (...parts: (string | undefined)[]) => parts.filter((p): p is string => !!p).sort((a, b) => b.length - a.length)[0]
const list = (v: unknown) => (Array.isArray(v) ? v : v ? [v] : []) as Node[]

/** Reads an RSS or Atom feed of written chapters. */
export function parseSerialFeed(xml: string, base: string): SerialFeed {
  let doc: Node
  try {
    doc = parser.parse(xml) as Node
  } catch {
    throw new Error('The feed is not valid XML')
  }
  const chapter = (id: string | undefined, title: string | undefined, link: string | undefined, publishedAt: Date | undefined, html: string | undefined): FeedChapter | null => {
    const guid = id ?? link
    return guid ? { key: sha256(guid), title: (title ?? '').slice(0, 500), link, publishedAt, html } : null
  }
  const channel = ((doc.rss as Node | undefined)?.channel ?? (doc['rdf:RDF'] as Node | undefined)?.channel) as Node | undefined
  if (channel) {
    const links = list(channel['atom:link'])
    const older = links.find((l) => ['prev-archive', 'next'].includes(attr(l, 'rel') ?? ''))
    const items = list(channel.item ?? (doc['rdf:RDF'] as Node | undefined)?.item)
    const writers = new Set(items.map((i) => text(i['dc:creator']) ?? text(i.author)).filter(Boolean))
    return {
      title: (plain(text(channel.title)) ?? '').slice(0, 500),
      // One name on every chapter is the writer's; several are a group blog's.
      author: plain(text(channel['itunes:author']) ?? (writers.size === 1 ? [...writers][0] : undefined))?.slice(0, 255),
      description: plain(text(channel.description)),
      siteUrl: absolute(list(channel.link).map(text).find((l) => l && /^https?:/i.test(l)), base),
      imageUrl: absolute(text((channel.image as Node | undefined)?.url), base),
      language: text(channel.language)?.slice(0, 35),
      chapters: items
        .map((i) => {
          const link = absolute(text(list(i.link)[0] ?? undefined), base)
          return chapter(text(i.guid), plain(text(i.title)), link, date(text(i.pubDate) ?? text(i['dc:date'])), longest(text(i['content:encoded']), text(i.description)))
        })
        .filter((c): c is FeedChapter => !!c),
      older: absolute(attr(older, 'href'), base),
      paged: /wordpress/i.test(text(channel.generator) ?? '')
    }
  }
  if (doc.feed) {
    const feed = doc.feed as Node
    const entries = list(feed.entry)
    return {
      title: (plain(text(feed.title)) ?? '').slice(0, 500),
      author: plain(text(list(feed.author)[0]?.name) ?? text(list(entries[0]?.author)[0]?.name))?.slice(0, 255),
      description: plain(text(feed.subtitle)),
      siteUrl: absolute(attr(atomLink(feed, 'alternate'), 'href'), base),
      imageUrl: absolute(text(feed.logo), base),
      language: attr(feed, 'xml:lang')?.slice(0, 35),
      chapters: entries
        .map((e) => chapter(text(e.id), plain(text(e.title)), absolute(attr(atomLink(e, 'alternate'), 'href'), base), date(text(e.published) ?? text(e.updated)), longest(text(e.content), text(e.summary))))
        .filter((c): c is FeedChapter => !!c),
      older: absolute(attr(atomLink(feed, 'prev-archive') ?? atomLink(feed, 'next'), 'href'), base),
      paged: false
    }
  }
  throw new Error('This is not a feed (no RSS channel or Atom feed in it)')
}

/** The feeds a web page names, the ones for comments last. */
export function feedsNamedIn(html: string, base: string): string[] {
  const found: string[] = []
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    if (!/type\s*=\s*["']application\/(rss|atom)\+xml["']/i.test(tag)) continue
    const href = absolute(/href\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]?.replace(/&amp;/g, '&'), base)
    if (href && !found.includes(href)) found.push(href)
  }
  return found.sort((a, b) => Number(/comment/i.test(a)) - Number(/comment/i.test(b)))
}
