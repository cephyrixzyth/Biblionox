import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { Op, QueryTypes } from 'sequelize'
import { DISCOVERY_SHELVES, type DiscoveryItem, type DiscoveryQuery, type DiscoveryShelf, type PluginManifest } from '@biblionox/sdk'
import { Contributor, DiscoveryPrice, PluginRecord, Setting, Work, WorkContributor } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { cacheDir } from '../sync/kepub.js'

/** An item as the apps get it: where it came from, how good a deal it is, and whether it's owned. */
export interface ShelfItem extends DiscoveryItem {
  /** pluginId:itemId, used to add a free book to the library. */
  key: string
  source: string
  /** 0 to 100; free books in a deals row count as 100. */
  discountPercent: number | null
  /** The highest price seen before, when the deal comes from the price history. */
  wasPrice?: { amount: number; currency: string }
  /** The library's own copy, when there is one. */
  ownedWorkId: string | null
}

export interface ShelfResult {
  shelf: DiscoveryShelf
  items: ShelfItem[]
  /** Sources that failed on their last try, with the reason. */
  problems: { source: string; error: string }[]
  /** True when some sources are still being asked and the row may fill in later. */
  pending: boolean
}

interface Cached {
  at: number
  items: DiscoveryItem[]
  error?: string
}

const TTL: Record<DiscoveryShelf, number> = { 'deals-digital': 6 * 3_600_000, 'deals-print': 6 * 3_600_000, free: 12 * 3_600_000, popular: 12 * 3_600_000 }

/** Rows of offers to buy, where the price is what matters. */
const isDeals = (shelf: DiscoveryShelf) => shelf === 'deals-digital' || shelf === 'deals-print'
/** A failed source is asked again after this long rather than on every page load. */
const RETRY_AFTER = 30 * 60_000

export const isShelf = (s: unknown): s is DiscoveryShelf => typeof s === 'string' && (DISCOVERY_SHELVES as readonly string[]).includes(s)

/** Lower case, no accents or punctuation, no leading article, no subtitle. */
export function normTitle(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s*[:([].*$/, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/^(the|a|an) /, '')
    .trim()
}

/** Last name only, which survives "Austen, Jane", "J. Austen" and "Jane Austen". */
export function authorKey(name: string | undefined): string {
  const n = (name ?? '').trim()
  const last = n.includes(',') ? n.split(',')[0] : n.split(/\s+/).pop() ?? ''
  return normTitle(last)
}

const setting = async (key: string) => (await Setting.findByPk(key))?.get('value') as string | undefined

export interface DiscoverySettings {
  /** Two-letter country for shop prices. */
  country: string
  /** A deal must be at least this much off, in percent. */
  minDiscount: number
  /** Show the shop rows at all. */
  enabled: boolean
}

export async function discoverySettings(env: NodeJS.ProcessEnv = process.env): Promise<DiscoverySettings> {
  const country = ((await setting('discovery.country')) ?? env.DISCOVERY_COUNTRY ?? 'US').toUpperCase()
  const min = Number((await setting('discovery.minDiscount')) ?? env.DISCOVERY_MIN_DISCOUNT ?? 50)
  const enabled = ((await setting('discovery.enabled')) ?? env.DISCOVERY ?? 'on') !== 'off'
  return { country: /^[A-Z]{2}$/.test(country) ? country : 'US', minDiscount: Number.isFinite(min) ? Math.min(95, Math.max(5, min)) : 50, enabled }
}

export async function saveDiscoverySettings(input: Partial<DiscoverySettings>) {
  const put = (key: string, value: string) => Setting.upsert({ key, value })
  if (input.country !== undefined) {
    const c = String(input.country).toUpperCase()
    if (!/^[A-Z]{2}$/.test(c)) throw new Error('country must be a two-letter code such as US')
    await put('discovery.country', c)
  }
  if (input.minDiscount !== undefined) {
    const n = Number(input.minDiscount)
    if (!Number.isFinite(n) || n < 5 || n > 95) throw new Error('minDiscount must be between 5 and 95')
    await put('discovery.minDiscount', String(Math.round(n)))
  }
  if (input.enabled !== undefined) await put('discovery.enabled', input.enabled ? 'on' : 'off')
  return discoverySettings()
}

const LANG3: Record<string, string> = { eng: 'en', spa: 'es', fre: 'fr', fra: 'fr', ger: 'de', deu: 'de', ita: 'it', por: 'pt', dut: 'nl', nld: 'nl', jpn: 'ja', chi: 'zh', zho: 'zh', rus: 'ru', pol: 'pl' }
const LANG_NAMES: Record<string, string> = { english: 'en', spanish: 'es', french: 'fr', german: 'de', italian: 'it', portuguese: 'pt', dutch: 'nl', japanese: 'ja', chinese: 'zh', russian: 'ru', polish: 'pl' }

export function shortLang(raw: string | null | undefined): string | null {
  const l = (raw ?? '').trim().toLowerCase()
  if (!l) return null
  if (LANG_NAMES[l]) return LANG_NAMES[l]
  const base = l.split(/[-_]/)[0]
  if (base.length === 2) return base
  return LANG3[base] ?? null
}

/**
 * Discovery rows from plugins: deals and free books. Answers are kept for some hours, in memory
 * and in the cache folder, so the home page doesn't ask every shop on every visit.
 */
export class DiscoveryService {
  private cache = new Map<string, Cached>()
  private inflight = new Map<string, Promise<Cached>>()
  private context: { at: number; value: Omit<DiscoveryQuery, 'shelf' | 'limit'> } | null = null
  private owned: { at: number; byTitle: Map<string, { id: string; authors: string[] }[]> } | null = null

  constructor(
    private readonly host: PluginHost,
    private readonly dir = path.join(cacheDir(), 'discovery')
  ) {}

  /** Enabled plugins that fill a shelf. */
  async sources(shelf: DiscoveryShelf): Promise<{ id: string; name: string }[]> {
    const out: { id: string; name: string }[] = []
    for (const id of await this.host.providers('discovery')) {
      const m = (await PluginRecord.findByPk(id))?.get('manifest') as PluginManifest | undefined
      if (m?.discoveryShelves?.includes(shelf)) out.push({ id, name: m.name })
    }
    return out
  }

  /** What plugins are told: country, the library's languages and its most-held authors. */
  async query(): Promise<Omit<DiscoveryQuery, 'shelf' | 'limit'>> {
    if (this.context && Date.now() - this.context.at < 3_600_000) return this.context.value
    const sequelize = Work.sequelize!
    const settings = await discoverySettings()
    const c = (n: string) => sequelize.getQueryInterface().quoteIdentifier(n)
    const authors = await sequelize.query<{ name: string; n: number }>(
      `SELECT ct.${c('name')} AS name, COUNT(*) AS n FROM ${c('work_contributors')} l JOIN ${c('contributors')} ct ON ct.${c('id')} = l.${c('contributorId')} ` +
        `WHERE l.${c('role')} IN ('author', 'writer') GROUP BY ct.${c('id')}, ct.${c('name')} ORDER BY COUNT(*) DESC, ct.${c('name')} ASC`,
      { type: QueryTypes.SELECT }
    )
    const langs = await sequelize.query<{ language: string; n: number }>(
      `SELECT ${c('language')} AS language, COUNT(*) AS n FROM ${c('works')} WHERE ${c('language')} IS NOT NULL GROUP BY ${c('language')} ORDER BY COUNT(*) DESC`,
      { type: QueryTypes.SELECT }
    )
    const languages = [...new Set(langs.map((l) => shortLang(l.language)).filter((l): l is string => !!l))].slice(0, 3)
    const value = {
      country: settings.country,
      languages: languages.length ? languages : ['en'],
      authors: authors.slice(0, 40).map((a) => a.name).filter((n) => n && !/^(unknown|various|anonymous)/i.test(n))
    }
    this.context = { at: Date.now(), value }
    return value
  }

  private file(key: string) {
    return path.join(this.dir, `${createHash('sha1').update(key).digest('hex')}.json`)
  }

  private load(key: string): Cached | undefined {
    const hit = this.cache.get(key)
    if (hit) return hit
    try {
      const f = this.file(key)
      if (!existsSync(f)) return undefined
      const saved = JSON.parse(readFileSync(f, 'utf8')) as Cached
      this.cache.set(key, saved)
      return saved
    } catch {
      return undefined
    }
  }

  private store(key: string, value: Cached) {
    this.cache.set(key, value)
    try {
      mkdirSync(this.dir, { recursive: true })
      writeFileSync(this.file(key), JSON.stringify(value))
    } catch {
      // The memory copy still works.
    }
  }

  private fresh(c: Cached | undefined, shelf: DiscoveryShelf) {
    if (!c) return false
    return Date.now() - c.at < (c.error ? RETRY_AFTER : TTL[shelf])
  }

  /** Asks one plugin for one shelf, once at a time, and remembers the answer. */
  fetch(pluginId: string, shelf: DiscoveryShelf, force = false): Promise<Cached> {
    const key = `${pluginId}|${shelf}`
    const old = this.load(key)
    if (!force && this.fresh(old, shelf)) return Promise.resolve(old!)
    const running = this.inflight.get(key)
    if (running) return running
    const p = (async () => {
      try {
        const q = { ...(await this.query()), shelf, limit: 40 }
        // A round of price checks is one request per author, spaced out to stay inside the shop's limits.
        const items = await this.host.invoke<DiscoveryItem[]>(pluginId, 'discovery', 'items', [q], 180_000)
        const value: Cached = { at: Date.now(), items: Array.isArray(items) ? items.slice(0, 500) : [] }
        if (isDeals(shelf)) await recordPrices(pluginId, value.items)
        this.store(key, value)
        return value
      } catch (err) {
        // Keep what worked last time, and say why this try failed.
        const value: Cached = { at: Date.now(), items: old?.items ?? [], error: (err as Error).message.slice(0, 300) }
        this.store(key, value)
        return value
      } finally {
        this.inflight.delete(key)
      }
    })()
    this.inflight.set(key, p)
    return p
  }

  /** Every shelf from every source, ignoring what is cached. Run by the refresh job. */
  async refreshAll() {
    for (const shelf of DISCOVERY_SHELVES) for (const s of await this.sources(shelf)) await this.fetch(s.id, shelf, true)
  }

  /** Looks up one cached item by its key, for adding a free book to the library. */
  find(key: string): (DiscoveryItem & { source: string }) | null {
    const [pluginId, ...rest] = key.split(':')
    const id = rest.join(':')
    for (const shelf of DISCOVERY_SHELVES) {
      const hit = this.load(`${pluginId}|${shelf}`)?.items.find((i) => i.id === id)
      if (hit) return { ...hit, source: pluginId }
    }
    return null
  }

  private async ownedIndex() {
    if (this.owned && Date.now() - this.owned.at < 10 * 60_000) return this.owned.byTitle
    const byTitle = new Map<string, { id: string; authors: string[] }[]>()
    const works = await Work.findAll({
      attributes: ['id', 'title'],
      include: [{ model: WorkContributor, as: 'credits', attributes: ['role'], include: [{ model: Contributor, as: 'contributor', attributes: ['name'] }] }]
    })
    for (const w of works) {
      const t = normTitle(w.get('title') as string)
      if (!t) continue
      const authors = ((w.get('credits') as WorkContributor[]) ?? [])
        .filter((c) => ['author', 'writer'].includes(c.get('role') as string))
        .map((c) => authorKey((c.get('contributor') as Contributor | undefined)?.get('name') as string))
      ;(byTitle.get(t) ?? byTitle.set(t, []).get(t)!).push({ id: w.get('id') as string, authors })
    }
    this.owned = { at: Date.now(), byTitle }
    return byTitle
  }

  /** Drops what a plugin answered before, so its next row is asked afresh. */
  forget(pluginId: string) {
    for (const shelf of DISCOVERY_SHELVES) {
      const key = `${pluginId}|${shelf}`
      this.cache.delete(key)
      try {
        rmSync(this.file(key), { force: true })
      } catch {
        // Nothing saved.
      }
    }
  }

  /** Forget the owned-books index, after a book is added. */
  forgetOwned() {
    this.owned = null
  }

  /**
   * One home page row. Waits up to `waitMs` for sources with nothing cached; the rest come from
   * the cache and are refreshed in the background.
   */
  async shelf(shelf: DiscoveryShelf, opts: { limit?: number; waitMs?: number; adultOk?: boolean } = {}): Promise<ShelfResult> {
    const limit = Math.min(60, Math.max(1, opts.limit ?? 24))
    const sources = await this.sources(shelf)
    let pending = false
    const results = await Promise.all(
      sources.map(async (s) => {
        const cached = this.load(`${s.id}|${shelf}`)
        const job = this.fetch(s.id, shelf)
        if (cached) return { source: s, value: cached }
        const timeout = new Promise<null>((r) => setTimeout(() => r(null), opts.waitMs ?? 8000))
        const value = await Promise.race([job, timeout])
        if (!value) pending = true
        return { source: s, value }
      })
    )
    const settings = await discoverySettings()
    const owned = await this.ownedIndex()
    const prices = !isDeals(shelf) ? new Map() : await priceHistory(results.flatMap((r) => (r.value?.items ?? []).map((i) => `${r.source.id}:${i.id}`)))
    const best = new Map<string, ShelfItem>()
    for (const r of results) {
      for (const item of r.value?.items ?? []) {
        if (item.adult && !opts.adultOk) continue
        const key = `${r.source.id}:${item.id}`
        const t = normTitle(item.title)
        const a = authorKey(item.authors[0])
        const ownedWork = (owned.get(t) ?? []).find((w) => !a || !w.authors.length || w.authors.includes(a))
        const shaped: ShelfItem = { ...item, key, source: r.source.name, discountPercent: null, ownedWorkId: ownedWork?.id ?? null }
        if (isDeals(shelf)) {
          const deal = dealOf(item, prices.get(key.slice(0, 255)))
          if (!deal || deal.percent < settings.minDiscount) continue
          // Already have it: a deal on it is noise, unless it's a printed copy.
          if (ownedWork && shelf === 'deals-digital') continue
          shaped.discountPercent = deal.percent
          if (deal.was) shaped.wasPrice = deal.was
        }
        const dedupe = `${t}|${a}|${item.format}`
        const prev = best.get(dedupe)
        if (!prev || (shaped.discountPercent ?? 0) > (prev.discountPercent ?? 0)) best.set(dedupe, shaped)
      }
    }
    let items = [...best.values()]
    if (!isDeals(shelf)) {
      // Take turns between sources so one site doesn't fill the row. Free books you don't have come
      // first; a chart keeps its own order.
      const bySource = new Map<string, ShelfItem[]>()
      for (const i of items) (bySource.get(i.source) ?? bySource.set(i.source, []).get(i.source)!).push(i)
      const lists = [...bySource.values()].map((l) => (shelf === 'popular' ? l : l.sort((x, y) => Number(!!x.ownedWorkId) - Number(!!y.ownedWorkId))))
      items = []
      for (let n = 0; lists.some((l) => l.length > n); n++) for (const l of lists) if (l[n]) items.push(l[n])
    } else {
      items.sort((x, y) => (y.discountPercent ?? 0) - (x.discountPercent ?? 0) || (x.price?.amount ?? 0) - (y.price?.amount ?? 0))
    }
    return {
      shelf,
      items: items.slice(0, limit),
      problems: results.filter((r) => r.value?.error).map((r) => ({ source: r.source.name, error: r.value!.error! })),
      pending
    }
  }
}

/** How good a deal an item is: from the shop's own list price, or from prices seen before. */
export function dealOf(item: DiscoveryItem, history?: { high: number; currency: string }): { percent: number; was?: { amount: number; currency: string } } | null {
  const now = item.price?.amount
  if (now === undefined) return null
  if (item.listPrice && item.listPrice.amount > now && item.listPrice.currency === (item.price?.currency ?? item.listPrice.currency)) {
    return { percent: Math.round((1 - now / item.listPrice.amount) * 100), was: item.listPrice }
  }
  if (now === 0 && !history) return { percent: 100 }
  if (history && history.high > now && history.currency === (item.price?.currency ?? history.currency)) {
    return { percent: Math.round((1 - now / history.high) * 100), was: { amount: history.high, currency: history.currency } }
  }
  return null
}

/** Remembers the highest and latest price of each priced item, so drops can be spotted later. */
export async function recordPrices(pluginId: string, items: DiscoveryItem[], now = new Date()) {
  const priced = items.filter((i) => i.price && !i.listPrice && Number.isFinite(i.price.amount))
  if (!priced.length) return
  const keys = priced.map((i) => `${pluginId}:${i.id}`.slice(0, 255))
  const existing = new Map((await DiscoveryPrice.findAll({ where: { key: { [Op.in]: keys } } })).map((p) => [p.get('key') as string, p]))
  for (const [n, item] of priced.entries()) {
    const key = keys[n]
    const amount = item.price!.amount
    const currency = item.price!.currency.slice(0, 3).toUpperCase()
    const row = existing.get(key)
    if (!row) {
      await DiscoveryPrice.create({ key, currency, high: amount, highAt: now, last: amount, lastAt: now })
      continue
    }
    // A change of currency starts the history again.
    if (row.get('currency') !== currency) row.set({ currency, high: amount, highAt: now })
    else if (amount >= (row.get('high') as number)) row.set({ high: amount, highAt: now })
    row.set({ last: amount, lastAt: now })
    await row.save()
  }
}

async function priceHistory(keys: string[]): Promise<Map<string, { high: number; currency: string }>> {
  const out = new Map<string, { high: number; currency: string }>()
  const unique = [...new Set(keys.map((k) => k.slice(0, 255)))]
  for (let i = 0; i < unique.length; i += 500) {
    for (const p of await DiscoveryPrice.findAll({ where: { key: { [Op.in]: unique.slice(i, i + 500) } } })) {
      out.set(p.get('key') as string, { high: p.get('high') as number, currency: p.get('currency') as string })
    }
  }
  return out
}

/** Prices not seen for half a year are forgotten. */
export async function prunePrices(now = new Date()) {
  return DiscoveryPrice.destroy({ where: { lastAt: { [Op.lt]: new Date(now.getTime() - 182 * 86_400_000) } } })
}
