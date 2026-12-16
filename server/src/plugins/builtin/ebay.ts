import type { DiscoveryItem, DiscoveryQuery, Plugin, PluginManifest } from '@biblionox/sdk'
import { getJson, tidy, USER_AGENT } from './discovery-util.js'

export const manifest: PluginManifest = {
  id: 'builtin.ebay',
  name: 'eBay',
  version: '1.0.0',
  sdk: 1,
  description:
    'Discounted printed books by authors in your library, for the Print deals row. Needs a free eBay developer key set (App ID and Cert ID) from the eBay developer program.',
  provides: ['discovery'],
  permissions: ['network'],
  discoveryShelves: ['deals-print'],
  settings: {
    type: 'object',
    properties: {
      clientId: { type: 'string', title: 'App ID (Client ID)' },
      clientSecret: { type: 'string', title: 'Cert ID (Client Secret)', secret: true },
      authors: { type: 'number', title: 'How many of your most-read authors to check', default: 10 },
      condition: { type: 'string', title: 'Condition: new, used or any', default: 'any' }
    }
  },
  homepage: 'https://developer.ebay.com'
}

const MARKETPLACES: Record<string, string> = { US: 'EBAY_US', GB: 'EBAY_GB', CA: 'EBAY_CA', AU: 'EBAY_AU', DE: 'EBAY_DE', FR: 'EBAY_FR', IT: 'EBAY_IT', ES: 'EBAY_ES', IE: 'EBAY_IE', NL: 'EBAY_NL' }
/** eBay's category for books. */
const BOOKS = '267'

interface Summary {
  itemId?: string
  title?: string
  price?: { value?: string; currency?: string }
  marketingPrice?: { originalPrice?: { value?: string; currency?: string }; discountPercentage?: string }
  image?: { imageUrl?: string }
  itemWebUrl?: string
  condition?: string
  itemEndDate?: string
}

export function toItem(s: Summary, author: string): DiscoveryItem | null {
  const price = Number(s.price?.value)
  if (!s.itemId || !s.title || !s.itemWebUrl || !Number.isFinite(price)) return null
  const was = Number(s.marketingPrice?.originalPrice?.value)
  return {
    id: s.itemId,
    title: s.title,
    authors: [author],
    format: 'print',
    url: s.itemWebUrl,
    coverUrl: s.image?.imageUrl,
    store: 'eBay',
    price: { amount: price, currency: s.price?.currency ?? 'USD' },
    listPrice: Number.isFinite(was) && was > price ? { amount: was, currency: s.marketingPrice?.originalPrice?.currency ?? s.price?.currency ?? 'USD' } : undefined,
    condition: s.condition,
    endsAt: s.itemEndDate
  }
}

let token: { value: string; expires: number } | null = null

async function appToken(id: string, secret: string): Promise<string> {
  if (token && token.expires > Date.now() + 60_000) return token.value
  const res = await fetch('https://api.ebay.com/identity/v1/oauth2/token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': USER_AGENT
    },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'https://api.ebay.com/oauth/api_scope' })
  })
  if (!res.ok) throw new Error(`eBay refused the developer key (${res.status})`)
  const body = (await res.json()) as { access_token: string; expires_in: number }
  token = { value: body.access_token, expires: Date.now() + body.expires_in * 1000 }
  return token.value
}

const plugin: Plugin = {
  register(api) {
    const keys = () => {
      const s = api.settings()
      const id = String(s.clientId ?? '').trim()
      const secret = String(s.clientSecret ?? '').trim()
      return id && secret ? { id, secret } : null
    }
    api.register('discovery', {
      async items(q: DiscoveryQuery): Promise<DiscoveryItem[]> {
        const k = keys()
        if (!k || q.shelf !== 'deals-print') return []
        const bearer = await appToken(k.id, k.secret)
        const condition = String(api.settings().condition ?? 'any').toLowerCase()
        const filters = ['buyingOptions:{FIXED_PRICE}']
        if (condition === 'new') filters.push('conditions:{NEW}')
        if (condition === 'used') filters.push('conditions:{USED}')
        const howMany = Math.min(25, Math.max(1, Number(api.settings().authors) || 10))
        const out: DiscoveryItem[] = []
        for (const author of q.authors.slice(0, howMany)) {
          const params = new URLSearchParams({ q: author, category_ids: BOOKS, filter: filters.join(','), limit: '50' })
          try {
            const body = await getJson<{ itemSummaries?: Summary[] }>(
              `https://api.ebay.com/buy/browse/v1/item_summary/search?${params}`,
              { headers: { Authorization: `Bearer ${bearer}`, 'X-EBAY-C-MARKETPLACE-ID': MARKETPLACES[q.country] ?? 'EBAY_US' } },
              'eBay'
            )
            out.push(...(body.itemSummaries ?? []).map((s) => toItem(s, author)).filter((i): i is DiscoveryItem => !!i && !!i.listPrice))
          } catch (err) {
            api.log('warn', `eBay search for ${author} failed: ${(err as Error).message}`)
          }
        }
        return tidy(out)
      },
      async test() {
        const k = keys()
        if (!k) return { ok: false, message: 'Add the App ID and Cert ID first' }
        await appToken(k.id, k.secret)
        return { ok: true }
      }
    })
  }
}
export default plugin
