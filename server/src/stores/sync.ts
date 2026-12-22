import type { LibraryPage, StoreItem } from '@biblionox/sdk'
import { Op, type Sequelize } from 'sequelize'
import { normalise } from '../acquisition/release.js'
import { bookOf, loadWork } from '../acquisition/wanted.js'
import { addWork, sortKey } from '../library/catalog.js'
import { Edition, Holding, StoreAccount, StoreTitle, Work, type Format, type StoreTitleInfo } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { callStore } from './accounts.js'

const MAX_PAGES = 500

export const formatOf = (kind: string): Extract<Format, 'ebook' | 'audiobook'> => (kind === 'ebook' ? 'ebook' : 'audiobook')

const infoOf = (i: StoreItem): StoreTitleInfo => ({
  subtitle: i.subtitle,
  authors: i.authors ?? [],
  narrators: i.narrators ?? [],
  series: i.series ?? [],
  publisher: i.publisher,
  language: i.language,
  releaseDate: i.releaseDate,
  isbn: i.isbn,
  asin: i.asin,
  description: i.description,
  runtimeSec: i.runtimeSec,
  coverUrl: i.coverUrl,
  unavailableReason: i.unavailableReason,
  progress: i.progress
})

/** Finds the work a store title belongs to: by ASIN or ISBN first, then by title and author. */
export async function findWork(item: Pick<StoreItem, 'title' | 'authors' | 'asin' | 'isbn'>): Promise<string | null> {
  const ids: Record<string, string>[] = []
  if (item.asin) ids.push({ asin: item.asin })
  if (item.isbn) ids.push({ isbn: item.isbn })
  if (ids.length) {
    const e = await Edition.findOne({ where: { [Op.or]: ids }, attributes: ['workId'] })
    if (e) return e.get('workId') as string
  }
  const title = normalise(item.title)
  if (!title) return null
  const candidates = await Work.findAll({ where: { [Op.or]: [{ title: item.title }, { sortTitle: sortKey(item.title) }] }, attributes: ['id'], limit: 20 })
  const authors = new Set((item.authors ?? []).map(normalise))
  for (const c of candidates) {
    const work = await loadWork(c.get('id') as string)
    if (!work) continue
    const book = bookOf(work)
    if (normalise(book.title) !== title) continue
    // With no author on either side, the title alone has to do.
    if (!authors.size || !book.authors.length || book.authors.some((a) => authors.has(normalise(a)))) return c.get('id') as string
  }
  return null
}

/** Makes sure the title shows as held at the store on a matching (or new) work. */
async function attach(sequelize: Sequelize, account: StoreAccount, row: StoreTitle, item: StoreItem) {
  const format = formatOf(item.kind)
  let workId = (row.get('workId') as string | null) ?? null
  if (workId && !(await Work.findByPk(workId, { attributes: ['id'] }))) workId = null
  workId ??= await findWork(item)
  const holdingId = row.get('storeHoldingId') as string | null
  if (workId && holdingId && (await Holding.findByPk(holdingId, { attributes: ['id'] }))) {
    row.set('workId', workId)
    return
  }
  const store = account.get('store') as string
  const storeRef = item.storeId
  const libraryId = (account.get('libraryId') as string | null) ?? undefined
  const editionFields = {
    format,
    language: item.language,
    publisher: item.publisher,
    releaseDate: item.releaseDate?.slice(0, 10),
    isbn: item.isbn,
    asin: item.asin,
    durationSec: item.runtimeSec,
    contributors: (item.narrators ?? []).map((name) => ({ name, role: 'narrator' as const }))
  }
  if (!workId) {
    const work = await addWork(sequelize, {
      title: item.title,
      subtitle: item.subtitle,
      description: item.description,
      language: item.language,
      externalIds: item.asin ? { asin: item.asin } : item.isbn ? { isbn: item.isbn } : {},
      contributors: (item.authors ?? []).map((name) => ({ name, role: 'author' as const })),
      series: item.series ?? [],
      editions: [{ ...editionFields, holdings: [{ kind: 'store', store, storeRef, libraryId }] }]
    })
    workId = work.get('id') as string
    const h = await Holding.findOne({ where: { kind: 'store', store, storeRef }, include: [{ model: Edition, as: 'edition', where: { workId } }] })
    row.set({ workId, storeHoldingId: h?.get('id') ?? null })
    return
  }
  // An edition of the same format and store id is reused; otherwise the store copy gets its own.
  const where = { workId, format, ...(item.asin ? { asin: item.asin } : item.isbn ? { isbn: item.isbn } : {}) }
  let edition = await Edition.findOne({ where })
  if (!edition) {
    const { contributors, ...fields } = editionFields
    void contributors
    edition = await Edition.create({ ...fields, workId })
  }
  const existing = await Holding.findOne({ where: { kind: 'store', store, storeRef, editionId: edition.get('id') } })
  const holding = existing ?? (await Holding.create({ kind: 'store', store, storeRef, libraryId: libraryId ?? null, editionId: edition.get('id') }))
  row.set({ workId, storeHoldingId: holding.get('id') })
}

export interface SyncResult {
  seen: number
  added: string[]
  removed: number
}

/** Reads the account's whole library from the store and brings the title list up to date. */
export async function syncAccount(sequelize: Sequelize, host: PluginHost, account: StoreAccount, signal?: AbortSignal): Promise<SyncResult> {
  // To the whole second: some databases keep times to the second, and a title seen in the first
  // moments of this sync must not look older than its start.
  const started = new Date(Math.floor(Date.now() / 1000) * 1000)
  const added: string[] = []
  let seen = 0
  let cursor: string | undefined
  for (let page = 0; page < MAX_PAGES; page++) {
    if (signal?.aborted) throw new Error('Sync stopped')
    const res = await callStore<LibraryPage>(host, account, 'library', [cursor])
    for (const item of res.items ?? []) {
      if (!item?.storeId || !item.title) continue
      seen++
      const [row, created] = await StoreTitle.findOrCreate({
        where: { accountId: account.get('id'), storeId: String(item.storeId) },
        defaults: { kind: item.kind, title: item.title.slice(0, 500), status: item.downloadable === false ? 'unavailable' : 'new' }
      })
      row.set({
        kind: item.kind,
        title: item.title.slice(0, 500),
        info: infoOf(item),
        extra: item.extra ?? null,
        region: item.region ?? null,
        purchasedAt: item.purchasedAt && !Number.isNaN(Date.parse(item.purchasedAt)) ? new Date(item.purchasedAt) : null,
        downloadable: item.downloadable !== false,
        lastSeenAt: new Date()
      })
      const status = row.get('status') as string
      if (item.downloadable === false && ['new', 'failed'].includes(status)) row.set('status', 'unavailable')
      if (item.downloadable !== false && status === 'unavailable') row.set('status', 'new')
      await attach(sequelize, account, row, item)
      await row.save()
      if (created && row.get('status') === 'new') added.push(row.get('id') as string)
    }
    cursor = res.cursor
    if (!cursor) break
  }
  // Titles the store no longer lists (returned, or removed from a subscription) stay, marked unavailable.
  const [removed] = await StoreTitle.update(
    { status: 'unavailable', downloadable: false },
    { where: { accountId: account.get('id'), status: { [Op.in]: ['new', 'failed'] }, lastSeenAt: { [Op.lt]: started } } }
  )
  account.set({ lastSyncAt: new Date(), lastError: null })
  await account.save()
  return { seen, added, removed }
}

export function titleJson(t: StoreTitle) {
  const info = t.get('info') as StoreTitleInfo
  return {
    id: t.get('id'),
    accountId: t.get('accountId'),
    storeId: t.get('storeId'),
    kind: t.get('kind'),
    title: t.get('title'),
    subtitle: info.subtitle ?? null,
    authors: info.authors ?? [],
    narrators: info.narrators ?? [],
    series: info.series ?? [],
    coverUrl: info.coverUrl ?? null,
    runtimeSec: info.runtimeSec ?? null,
    region: t.get('region') ?? null,
    purchasedAt: t.get('purchasedAt') ?? null,
    downloadable: t.get('downloadable'),
    unavailableReason: info.unavailableReason ?? null,
    status: t.get('status'),
    progress: t.get('progress'),
    error: t.get('error') ?? null,
    errorKind: t.get('errorKind') ?? null,
    retryAfter: t.get('retryAfter') ?? null,
    workId: t.get('workId') ?? null,
    localHoldingId: t.get('localHoldingId') ?? null,
    downloadedAt: t.get('downloadedAt') ?? null
  }
}
