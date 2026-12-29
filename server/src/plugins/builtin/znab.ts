import type { ConnectionSettings, IndexerTestResult, MediaKind, Protocol, Release, SearchQuery, SettingsSchema } from '@biblionox/sdk'
import { XMLParser } from 'fast-xml-parser'

/**
 * Shared code for the Torznab and Newznab indexer plugins. Both speak the same RSS-based search
 * API; Torznab results are torrents and Newznab results are NZB files.
 */
export const znabSettings: SettingsSchema = {
  type: 'object',
  properties: {
    url: { type: 'string', title: 'Indexer address (without /api)' },
    apiPath: { type: 'string', title: 'API path', default: '/api' },
    apiKey: { type: 'string', title: 'API key', secret: true },
    ebookCategories: { type: 'string', title: 'Ebook categories', default: '7000,7020' },
    audiobookCategories: { type: 'string', title: 'Audiobook categories', default: '3030' },
    comicCategories: { type: 'string', title: 'Comic categories', default: '7030' },
    magazineCategories: { type: 'string', title: 'Magazine categories', default: '7010' }
  },
  required: ['url']
}

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', parseAttributeValue: false, isArray: (name) => ['item', 'category', 'subcat'].includes(name) || name.endsWith(':attr') })

const str = (v: unknown) => (v == null ? '' : typeof v === 'object' ? String((v as Record<string, unknown>)['#text'] ?? '') : String(v))

function categories(settings: ConnectionSettings, kind: MediaKind | 'magazine'): string {
  return String(settings[`${kind}Categories`] ?? '').replace(/\s+/g, '')
}

function endpoint(settings: ConnectionSettings, params: Record<string, string>) {
  const base = String(settings.url ?? '').replace(/\/+$/, '')
  if (!/^https?:\/\//.test(base)) throw new Error('The indexer address must start with http:// or https://')
  const url = new URL(base + String(settings.apiPath || '/api'))
  for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, v)
  if (settings.apiKey) url.searchParams.set('apikey', String(settings.apiKey))
  return url
}

async function call(settings: ConnectionSettings, params: Record<string, string>) {
  const res = await fetch(endpoint(settings, params), { headers: { Accept: 'application/rss+xml, application/xml, text/xml' }, signal: AbortSignal.timeout(30_000) })
  const text = await res.text()
  if (!res.ok) throw new Error(`The indexer answered ${res.status}`)
  const doc = parser.parse(text) as Record<string, unknown>
  const err = doc.error as Record<string, string> | undefined
  if (err) throw new Error(`The indexer said: ${err['@description'] ?? err['@code'] ?? 'error'}`)
  return doc
}

/** Turns an RSS feed from a Torznab or Newznab indexer into releases. */
export function parseFeed(doc: Record<string, unknown>, protocol: Protocol): Release[] {
  const channel = ((doc.rss as Record<string, unknown>)?.channel ?? {}) as Record<string, unknown>
  const items = (channel.item as Record<string, unknown>[]) ?? []
  const out: Release[] = []
  for (const item of items) {
    const attrs: Record<string, string> = {}
    for (const key of Object.keys(item)) {
      if (!key.endsWith(':attr')) continue
      for (const a of item[key] as Record<string, string>[]) if (a['@name']) attrs[a['@name'].toLowerCase()] = String(a['@value'] ?? '')
    }
    const enclosure = item.enclosure as Record<string, string> | undefined
    const link = str(item.link)
    const title = str(item.title).trim()
    if (!title) continue
    const magnet = attrs.magneturl || (link.startsWith('magnet:') ? link : undefined)
    const downloadUrl = enclosure?.['@url'] && !enclosure['@url'].startsWith('magnet:') ? enclosure['@url'] : link && !link.startsWith('magnet:') ? link : undefined
    const size = Number(attrs.size || enclosure?.['@length'] || str(item.size)) || undefined
    const cats = [...((item.category as unknown[]) ?? []).map((c) => Number(str(c))), ...(attrs.category ? attrs.category.split(',').map(Number) : [])].filter((n) => Number.isFinite(n) && n > 0)
    const pub = str(item.pubDate)
    out.push({
      guid: str(item.guid) || downloadUrl || magnet || title,
      title,
      protocol,
      downloadUrl,
      magnet,
      infoHash: attrs.infohash?.toLowerCase(),
      infoUrl: str(item.comments) || undefined,
      size,
      seeders: attrs.seeders !== undefined ? Number(attrs.seeders) : undefined,
      leechers: attrs.peers !== undefined && attrs.seeders !== undefined ? Math.max(0, Number(attrs.peers) - Number(attrs.seeders)) : undefined,
      grabs: attrs.grabs !== undefined ? Number(attrs.grabs) : undefined,
      publishedAt: pub && !Number.isNaN(Date.parse(pub)) ? new Date(pub).toISOString() : undefined,
      categories: [...new Set(cats)]
    })
  }
  return out
}

export function znabIndexer(protocol: Protocol) {
  return {
    async search(settings: ConnectionSettings, query: SearchQuery): Promise<Release[]> {
      const doc = await call(settings, {
        t: 'search',
        q: query.term,
        cat: query.categories?.join(',') || categories(settings, query.magazine ? 'magazine' : query.kind),
        limit: String(query.limit ?? 100),
        extended: '1'
      })
      return parseFeed(doc, protocol)
    },
    async recent(settings: ConnectionSettings, kind: MediaKind): Promise<Release[]> {
      return parseFeed(await call(settings, { t: 'search', cat: categories(settings, kind), limit: '100', extended: '1' }), protocol)
    },
    async test(settings: ConnectionSettings): Promise<IndexerTestResult> {
      const doc = await call(settings, { t: 'caps' })
      const caps = (doc.caps ?? {}) as Record<string, unknown>
      const list = ((caps.categories as Record<string, unknown>)?.category as Record<string, unknown>[]) ?? []
      const cats: { id: number; name: string }[] = []
      for (const c of list) {
        cats.push({ id: Number(c['@id']), name: String(c['@name']) })
        for (const s of (c.subcat as Record<string, unknown>[]) ?? []) cats.push({ id: Number(s['@id']), name: `${c['@name']}/${s['@name']}` })
      }
      return { ok: true, message: `Connected; ${cats.length} categories`, categories: cats }
    }
  }
}
