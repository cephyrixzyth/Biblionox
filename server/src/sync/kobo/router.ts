import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import express, { type Request, type Response, type Router } from 'express'
import { Op, QueryTypes, UniqueConstraintError, type Sequelize } from 'sequelize'
import { addMeasuredTime } from '../../journal/track.js'
import { latestEvents, recordProgress } from '../../library/progress.js'
import {
  Contributor,
  Device,
  Edition,
  KoboReadingState,
  KoboSyncedBook,
  Series,
  Work,
  WorkContributor,
  WorkSeries
} from '../../model/index.js'
import { readerAuth } from '../auth.js'
import { sha256 } from '../devices.js'
import { cachedAccess, visibleWorkSql, type Access } from '../../auth/access.js'
import { coverFor } from '../covers.js'
import { kepubFor } from '../kepub.js'
import { sendFile } from '../opds.js'
import { publicBase } from '../api.js'
import { fallbackResources, storeBase } from './resources.js'
import { UUID } from '../../ids.js'

/**
 * Kobo sync. The Kobo's api_endpoint points at /kobo/<device token>; the Kobo then pulls the
 * library from here as if it were the store. Books go over as KEPUB, reading position flows
 * both ways, and with the store proxy on, anything that isn't ours (store purchases, sign-in,
 * the shop) is passed through to the Kobo store so it keeps working.
 */

const BATCH = 100
const SYNC_TOKEN = 'x-kobo-synctoken'
const NO_CATEGORY = '00000000-0000-0000-0000-000000000001'

interface SyncToken {
  v: 1
  /** Reading states changed after this were not sent yet. */
  statesAt: string
  /** The store's own token, passed back to it on the next sync. */
  store?: string
  /** The library's mark when the last sync found nothing left to send. */
  seen?: string
  /** While a long sync is being sent in batches: the last book sent, so the next batch starts after it. */
  after?: string
}

function readToken(req: Request): SyncToken | null {
  const raw = req.header(SYNC_TOKEN)
  if (!raw) return null
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'))
    if (parsed?.v === 1 && typeof parsed.statesAt === 'string') return parsed as SyncToken
  } catch {
    // Not ours: a token the store issued before this server took over.
  }
  return null
}

const writeToken = (t: SyncToken) => Buffer.from(JSON.stringify(t)).toString('base64')

const koboTime = (d: Date | string | null | undefined) => new Date(d ?? Date.now()).toISOString().replace(/\.\d{3}Z$/, 'Z')

interface Settings {
  libraryIds?: string[]
  storeProxy?: boolean
  kepub?: boolean
}

const settingsOf = (d: Device) => (d.get('settings') as Settings) ?? {}
const proxyOn = (req: Request) => settingsOf(req.device!).storeProxy !== false

// ---------------------------------------------------------------- store proxy

const HOP_HEADERS = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'keep-alive', 'accept-encoding', 'upgrade', 'proxy-connection', 'te', 'trailer'])

/** The store URL for a request: the path after /kobo/<token>. */
const storeUrl = (req: Request) => `${storeBase()}${req.url}`

async function storeFetch(req: Request, extraHeaders: Record<string, string> = {}, url = storeUrl(req)) {
  const headers: Record<string, string> = {}
  for (const [k, v] of Object.entries(req.headers)) if (!HOP_HEADERS.has(k) && typeof v === 'string') headers[k] = v
  Object.assign(headers, extraHeaders)
  const body = ['GET', 'HEAD'].includes(req.method) || !Buffer.isBuffer(req.body) || !req.body.length ? undefined : new Uint8Array(req.body)
  return fetch(url, { method: req.method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(15_000) })
}

/** Passes a request we don't handle to the store, or answers with an empty object. */
async function passThrough(req: Request, res: Response) {
  if (!proxyOn(req)) return void res.json({})
  try {
    // The Kobo turns other methods into GET when redirected, so only GET is redirected.
    if (req.method === 'GET') return void res.redirect(307, storeUrl(req))
    const upstream = await storeFetch(req)
    res.status(upstream.status)
    upstream.headers.forEach((v, k) => {
      if (!HOP_HEADERS.has(k) && k !== 'content-encoding') res.setHeader(k, v)
    })
    res.send(Buffer.from(await upstream.arrayBuffer()))
  } catch (err) {
    console.error('kobo: store request failed', err instanceof Error ? err.message : err)
    if (!res.headersSent) res.json({})
  }
}

function fakeAuth(req: Request, res: Response) {
  const body = parseJson(req) as { UserKey?: string }
  res.json({
    AccessToken: randomBytes(24).toString('base64'),
    RefreshToken: randomBytes(24).toString('base64'),
    TokenType: 'Bearer',
    TrackingId: randomUUID(),
    UserKey: body?.UserKey ?? ''
  })
}

function parseJson(req: Request): unknown {
  if (!Buffer.isBuffer(req.body) || !req.body.length) return {}
  try {
    return JSON.parse(req.body.toString('utf8'))
  } catch {
    return null
  }
}

// ---------------------------------------------------------------- library

interface Eligible {
  holdingId: string
  workId: string
  path: string
  changedAt: Date
  createdAt: Date
}

/** Lists split into pieces small enough for every database's limit on values in one statement. */
function chunks<T>(list: T[], size = 500): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

export class KoboLibrary {
  constructor(private sequelize: Sequelize) {}

  private q = (name: string) => this.sequelize.getQueryInterface().quoteIdentifier(name)
  /** False, as this database writes it. */
  private get no() {
    return this.sequelize.getDialect() === 'postgres' ? 'false' : '0'
  }

  /** The tables and conditions that pick the books a device should have: local EPUBs in the chosen libraries. */
  private eligibleSql(settings: Settings, access?: Access) {
    const q = this.q
    let where = `h.${q('kind')} = 'local' AND e.${q('format')} = 'ebook' AND LOWER(f.${q('path')}) LIKE '%.epub'`
    if (settings.libraryIds?.length) where += ` AND h.${q('libraryId')} IN (${settings.libraryIds.map((l) => this.sequelize.escape(l)).join(', ')})`
    // Only what the device's owner may see.
    if (access?.libraryIds) where += access.libraryIds.length ? ` AND h.${q('libraryId')} IN (${access.libraryIds.map((l) => this.sequelize.escape(l)).join(', ')})` : ' AND 1 = 0'
    const visible = access ? visibleWorkSql(access, `w.${q('id')}`, `w.${q('ageRating')}`) : null
    if (visible) where += ` AND ${visible}`
    const from =
      `${q('holdings')} h JOIN ${q('editions')} e ON e.${q('id')} = h.${q('editionId')} JOIN ${q('works')} w ON w.${q('id')} = e.${q('workId')} ` +
      `JOIN ${q('files')} f ON f.${q('holdingId')} = h.${q('id')}`
    const columns =
      `h.${q('id')} AS ${q('holdingId')}, e.${q('workId')} AS ${q('workId')}, f.${q('path')} AS ${q('path')}, ` +
      `h.${q('updatedAt')} AS ${q('hU')}, e.${q('updatedAt')} AS ${q('eU')}, w.${q('updatedAt')} AS ${q('wU')}, h.${q('createdAt')} AS ${q('hC')}`
    return { columns, from, where }
  }

  private books(rows: Record<string, unknown>[]): Map<string, Eligible> {
    const out = new Map<string, Eligible>()
    for (const r of rows) {
      const holdingId = String(r.holdingId)
      if (out.has(holdingId)) continue
      const times = [r.hU, r.eU, r.wU].map((t) => new Date(t as string).getTime())
      out.set(holdingId, { holdingId, workId: String(r.workId), path: String(r.path), changedAt: new Date(Math.max(...times)), createdAt: new Date(r.hC as string) })
    }
    return out
  }

  /** Every book this device should have, or just the ones named. */
  async eligible(settings: Settings, holdingId?: string | string[], access?: Access): Promise<Map<string, Eligible>> {
    const q = this.q
    const { columns, from, where } = this.eligibleSql(settings, access)
    // One book's metadata or download only needs that book checked, not the whole library listed.
    const ids = holdingId === undefined ? null : [holdingId].flat()
    if (ids && !ids.length) return new Map()
    const only = ids ? ` AND h.${q('id')} IN (${ids.map((id) => this.sequelize.escape(id)).join(', ')})` : ''
    const rows = await this.sequelize.query<Record<string, unknown>>(`SELECT ${columns} FROM ${from} WHERE ${where}${only} ORDER BY h.${q('createdAt')}, h.${q('id')}`, {
      type: QueryTypes.SELECT
    })
    return this.books(rows)
  }

  /**
   * The next books to send to a device: ones it doesn't have yet, and ones that changed since
   * they were sent. The database picks them, so a sync costs the same on a large library as on
   * a small one. `isNew` says which kind each is; `more` says whether another batch waits.
   */
  async pending(deviceId: string, settings: Settings, access: Access | undefined, limit: number, after?: string) {
    const q = this.q
    const mssql = this.sequelize.getDialect() === 'mssql'
    const since = (col: string) => `${col} > s.${q('syncedAt')}`
    let where = `h.${q('kind')} = 'local'`
    if (after) where += ` AND h.${q('id')} > ${this.sequelize.escape(after)}`
    if (settings.libraryIds?.length) where += ` AND h.${q('libraryId')} IN (${settings.libraryIds.map((l) => this.sequelize.escape(l)).join(', ')})`
    if (access?.libraryIds) where += access.libraryIds.length ? ` AND h.${q('libraryId')} IN (${access.libraryIds.map((l) => this.sequelize.escape(l)).join(', ')})` : ' AND 1 = 0'
    const visible = access ? visibleWorkSql(access, `w.${q('id')}`, `w.${q('ageRating')}`) : null
    // Holdings are walked in id order and the walk stops at a full batch, which is why the other
    // tables are only looked into per holding. The Kobo sorts books itself, so the order is free.
    // The checks are counts, not EXISTS: MySQL and MariaDB turn EXISTS into a join and then start
    // from the wrong table, reading all of it.
    const sql =
      `SELECT ${mssql ? `TOP ${limit + 1} ` : ''}h.${q('id')} AS ${q('holdingId')}, s.${q('id')} AS ${q('syncedId')} ` +
      `FROM ${q('holdings')} h LEFT JOIN ${q('kobo_synced_books')} s ON s.${q('holdingId')} = h.${q('id')} AND s.${q('deviceId')} = ${this.sequelize.escape(deviceId)} ` +
      `WHERE ${where} AND (s.${q('id')} IS NULL OR s.${q('archived')} = ${this.no}) ` +
      `AND (SELECT COUNT(*) FROM ${q('editions')} e JOIN ${q('works')} w ON w.${q('id')} = e.${q('workId')} WHERE e.${q('id')} = h.${q('editionId')} AND e.${q('format')} = 'ebook'` +
      `${visible ? ` AND ${visible}` : ''} AND (s.${q('id')} IS NULL OR ${since(`h.${q('updatedAt')}`)} OR ${since(`e.${q('updatedAt')}`)} OR ${since(`w.${q('updatedAt')}`)})) > 0 ` +
      `AND (SELECT COUNT(*) FROM ${q('files')} f WHERE f.${q('holdingId')} = h.${q('id')} AND LOWER(f.${q('path')}) LIKE '%.epub') > 0 ` +
      `ORDER BY h.${q('id')}${mssql ? '' : ` LIMIT ${limit + 1}`}`
    const rows = await this.sequelize.query<Record<string, unknown>>(sql, { type: QueryTypes.SELECT })
    const picked = rows.slice(0, limit)
    const details = await this.eligible(settings, picked.map((r) => String(r.holdingId)), access)
    const books = picked.flatMap((r) => {
      const book = details.get(String(r.holdingId))
      return book ? [{ ...book, syncedId: r.syncedId ? String(r.syncedId) : null }] : []
    })
    return { books, more: rows.length > limit, last: picked.length ? String(picked.at(-1)!.holdingId) : undefined }
  }

  /**
   * A short mark of everything that decides which books a device gets: the library's books and
   * files, the device's settings and what its owner may see. Two syncs with the same mark have
   * nothing to send each other, so the everyday sync can skip going through the library.
   * `settled` is false while the newest change is only a moment old: times are kept to the
   * second on some databases, so another change could still land on the same mark.
   */
  async mark(settings: Settings, access?: Access): Promise<{ value: string; settled: boolean }> {
    const q = this.q
    const parts: unknown[] = [settings, access ?? null]
    let newest = 0
    const tables: [string, string][] = [['holdings', 'updatedAt'], ['editions', 'updatedAt'], ['works', 'updatedAt'], ['files', 'updatedAt']]
    if (access?.hiddenTags.length) tables.push(['work_tags', 'createdAt'])
    for (const [table, column] of tables) {
      const [row] = await this.sequelize.query<{ n: number | string; m: string | Date | null }>(`SELECT COUNT(*) AS ${q('n')}, MAX(${q(column)}) AS ${q('m')} FROM ${q(table)}`, { type: QueryTypes.SELECT })
      const at = row?.m ? new Date(row.m).getTime() : 0
      newest = Math.max(newest, at)
      parts.push([table, Number(row?.n ?? 0), at])
    }
    return { value: sha256(JSON.stringify(parts)), settled: Date.now() - newest > 3000 }
  }

  /** Books a device was sent that are no longer for it: gone from the library, or from the device's libraries. */
  async removed(deviceId: string, settings: Settings, access?: Access): Promise<{ id: string; holdingId: string; createdAt: Date }[]> {
    const q = this.q
    const { from, where } = this.eligibleSql(settings, access)
    const rows = await this.sequelize.query<Record<string, unknown>>(
      `SELECT s.${q('id')} AS ${q('id')}, s.${q('holdingId')} AS ${q('holdingId')}, s.${q('createdAt')} AS ${q('createdAt')} FROM ${q('kobo_synced_books')} s ` +
        `WHERE s.${q('deviceId')} = ${this.sequelize.escape(deviceId)} AND s.${q('archived')} = ${this.no} ` +
        `AND NOT EXISTS (SELECT 1 FROM ${from} WHERE h.${q('id')} = s.${q('holdingId')} AND ${where})`,
      { type: QueryTypes.SELECT }
    )
    return rows.map((r) => ({ id: String(r.id), holdingId: String(r.holdingId), createdAt: new Date(r.createdAt as string) }))
  }

  /** Which of these books the device has (and has not removed). */
  async onDevice(deviceId: string, holdingIds: string[]): Promise<Set<string>> {
    const out = new Set<string>()
    for (const ids of chunks([...new Set(holdingIds)])) {
      const rows = await KoboSyncedBook.findAll({ where: { deviceId, archived: false, holdingId: { [Op.in]: ids } }, attributes: ['holdingId'], raw: true })
      for (const r of rows) out.add(String((r as unknown as { holdingId: string }).holdingId))
    }
    return out
  }

  /** The works with these ids, with everything a Kobo is told about a book, by id. */
  async works(workIds: string[]): Promise<Map<string, Work>> {
    const works = await Work.findAll({
      where: { id: { [Op.in]: [...new Set(workIds)] } },
      include: [
        { model: WorkContributor, as: 'credits', include: [{ model: Contributor, as: 'contributor' }] },
        { model: WorkSeries, as: 'seriesLinks', include: [{ model: Series, as: 'series' }] },
        { model: Edition, as: 'editions', where: { format: 'ebook' }, required: false }
      ]
    })
    return new Map(works.map((w) => [w.get('id') as string, w]))
  }
}

function entitlement(id: string, created: Date, modified: Date, removed = false) {
  return {
    Accessibility: 'Full',
    ActivePeriod: { From: koboTime(new Date()) },
    Created: koboTime(created),
    CrossRevisionId: id,
    Id: id,
    IsRemoved: removed,
    IsHiddenFromArchive: false,
    IsLocked: false,
    LastModified: koboTime(modified),
    OriginCategory: 'Imported',
    RevisionId: id,
    Status: 'Active'
  }
}

async function metadata(work: Work | undefined, book: Eligible, urlBase: string, kepub: boolean) {
  const id = book.holdingId
  const credits = ((work?.get('credits') as WorkContributor[]) ?? [])
    .filter((c) => ['author', 'writer'].includes(c.get('role') as string))
    .sort((a, b) => ((a.get('position') as number) ?? 0) - ((b.get('position') as number) ?? 0))
    .map((c) => (c.get('contributor') as Contributor).get('name') as string)
  const edition = ((work?.get('editions') as Edition[]) ?? [])[0]
  const seriesLink = ((work?.get('seriesLinks') as WorkSeries[]) ?? [])[0]
  let size = 0
  try {
    size = (await stat(book.path)).size
  } catch {
    // Missing file: the download will fail and the Kobo will retry later.
  }
  const formats = kepub ? ['KEPUB', 'EPUB3'] : ['EPUB3']
  const meta: Record<string, unknown> = {
    Categories: [NO_CATEGORY],
    CoverImageId: id,
    CrossRevisionId: id,
    CurrentDisplayPrice: { CurrencyCode: 'USD', TotalAmount: 0 },
    CurrentLoveDisplayPrice: { TotalAmount: 0 },
    Description: (work?.get('description') as string) ?? null,
    DownloadUrls: formats.map((f) => ({ Format: f, Size: size, Url: `${urlBase}/download/${id}/${f === 'KEPUB' ? 'kepub' : 'epub'}`, Platform: 'Generic' })),
    EntitlementId: id,
    ExternalIds: [],
    Genre: NO_CATEGORY,
    IsEligibleForKoboLove: false,
    IsInternetArchive: false,
    IsPreOrder: false,
    IsSocialEnabled: true,
    Language: ((work?.get('language') as string) ?? (edition?.get('language') as string) ?? 'en').slice(0, 2),
    PhoneticPronunciations: {},
    PublicationDate: koboTime((edition?.get('releaseDate') as string) || book.createdAt),
    Publisher: { Imprint: '', Name: (edition?.get('publisher') as string) ?? '' },
    RevisionId: id,
    Title: (work?.get('title') as string) ?? 'Untitled',
    WorkId: book.workId,
    ContributorRoles: credits.map((Name) => ({ Name })),
    Contributors: credits
  }
  if (seriesLink) {
    const s = seriesLink.get('series') as Series
    const number = (seriesLink.get('position') as string) ?? ''
    meta.Series = { Name: s.get('name'), Number: number, NumberFloat: Number.parseFloat(number) || 0, Id: s.get('id') }
  }
  return meta
}

function stateJson(s: KoboReadingState) {
  const changed = koboTime(s.get('updatedAt') as Date)
  const bookmark: Record<string, unknown> = { LastModified: changed }
  const pct = s.get('progressPercent') as number | null
  if (pct != null) bookmark.ProgressPercent = Number.isInteger(pct) ? pct : Math.round(pct * 100) / 100
  const cpct = s.get('contentSourceProgressPercent') as number | null
  if (cpct != null) bookmark.ContentSourceProgressPercent = cpct
  if (s.get('locationValue')) bookmark.Location = { Value: s.get('locationValue'), Type: s.get('locationType'), Source: s.get('locationSource') }
  const stats: Record<string, unknown> = { LastModified: changed }
  if (s.get('spentReadingMinutes')) stats.SpentReadingMinutes = s.get('spentReadingMinutes')
  if (s.get('remainingTimeMinutes')) stats.RemainingTimeMinutes = s.get('remainingTimeMinutes')
  const status: Record<string, unknown> = { LastModified: changed, Status: s.get('status'), TimesStartedReading: s.get('timesStartedReading') }
  if (s.get('lastTimeStartedReading')) status.LastTimeStartedReading = koboTime(s.get('lastTimeStartedReading') as Date)
  return {
    EntitlementId: s.get('holdingId'),
    Created: koboTime(s.get('createdAt') as Date),
    LastModified: changed,
    PriorityTimestamp: changed,
    StatusInfo: status,
    Statistics: stats,
    CurrentBookmark: bookmark
  }
}

const isKoboLocator = (locator: unknown) => typeof locator === 'string' && locator.startsWith('{"type":"kobo"')

/**
 * Positions saved by other readers (web, KOReader, apps) since the Kobo last synced become
 * Kobo reading states, so the Kobo opens the book near where you left off elsewhere. The
 * Kobo's own location is dropped when that happens, because it points at the old place.
 */
async function adoptOtherProgress(userId: string, since: Date, wanted: (holdingIds: string[]) => Promise<Set<string>>) {
  const events = await latestEvents(userId, { since })
  if (!events.length) return
  const holdingIds = await wanted(events.map((e) => e.get('holdingId') as string))
  const seen = new Set<string>()
  for (const e of events) {
    const holdingId = e.get('holdingId') as string
    if (seen.has(holdingId) || !holdingIds.has(holdingId)) continue
    seen.add(holdingId)
    if (isKoboLocator(e.get('locator'))) continue
    const at = e.get('at') as Date
    const [state] = await KoboReadingState.findOrCreate({ where: { userId, holdingId }, defaults: { userId, holdingId, status: 'ReadyToRead' } })
    if ((state.get('updatedAt') as Date).getTime() >= at.getTime() && state.get('status') !== 'ReadyToRead') continue
    const finished = Boolean(e.get('finished'))
    // A book first opened elsewhere counts as started, as it would if it were opened on the Kobo.
    const started = !finished && state.get('status') !== 'Reading' ? { timesStartedReading: ((state.get('timesStartedReading') as number) ?? 0) + 1, lastTimeStartedReading: at } : {}
    await state.update({
      ...started,
      status: finished ? 'Finished' : 'Reading',
      progressPercent: Math.round((e.get('fraction') as number) * 10000) / 100,
      contentSourceProgressPercent: null,
      locationValue: null,
      locationType: null,
      locationSource: null
    })
  }
}

// ---------------------------------------------------------------- router

export function koboRouter(sequelize: Sequelize): Router {
  const lib = new KoboLibrary(sequelize)
  const r = express.Router({ mergeParams: true })
  // Sign-in first, so only a known device can send a large body.
  r.use(readerAuth('kobo'))
  r.use(express.raw({ type: () => true, limit: '5mb' }))

  const urlBase = (req: Request) => `${publicBase(req)}/kobo/${encodeURIComponent(String(req.params.deviceToken))}`
  const wrap =
    (fn: (req: Request, res: Response) => Promise<unknown>) =>
    (req: Request, res: Response) => {
      fn(req, res).catch((err) => {
        console.error('kobo error', err)
        if (!res.headersSent) res.status(500).json({ error: 'Server error' })
      })
    }

  r.get('/', (_req, res) => void res.json({}))

  r.get(
    '/v1/initialization',
    wrap(async (req, res) => {
      let resources: Record<string, unknown> | null = null
      if (proxyOn(req)) {
        try {
          const upstream = await storeFetch(req)
          const json = (await upstream.json()) as { Resources?: Record<string, unknown> }
          resources = json.Resources ?? null
        } catch (err) {
          console.error('kobo: store initialization failed, using built-in resources', err instanceof Error ? err.message : err)
        }
      }
      resources ??= fallbackResources()
      const base = urlBase(req)
      resources.library_sync = `${base}/v1/library/sync`
      resources.image_host = publicBase(req)
      resources.image_url_template = `${base}/{ImageId}/{Width}/{Height}/false/image.jpg`
      resources.image_url_quality_template = `${base}/{ImageId}/{Width}/{Height}/{Quality}/{IsGreyscale}/image.jpg`
      res.setHeader('x-kobo-apitoken', 'e30=')
      res.json({ Resources: resources })
    })
  )

  r.post(
    ['/v1/auth/device', '/v1/auth/refresh'],
    wrap(async (req, res) => {
      if (proxyOn(req)) {
        try {
          const upstream = await storeFetch(req)
          if (upstream.ok) return void res.status(upstream.status).json(await upstream.json())
        } catch {
          // Fall back to local tokens; this server doesn't check them.
        }
      }
      fakeAuth(req, res)
    })
  )

  r.get(
    '/v1/library/sync',
    wrap(async (req, res) => {
      const device = req.device!
      const deviceId = device.get('id') as string
      const userId = device.get('userId') as string
      const settings = settingsOf(device)
      const incoming = readToken(req)
      const token: SyncToken = incoming ?? { v: 1, statesAt: new Date(0).toISOString(), store: req.header(SYNC_TOKEN) || undefined }
      // A Kobo without our token has been reset or is new: send it everything again.
      if (!incoming) await KoboSyncedBook.destroy({ where: { deviceId, archived: false } })

      const access = cachedAccess(req)
      const results: Record<string, unknown>[] = []
      const now = new Date()

      // A long sync goes over in batches. Each batch starts after the last book of the one before;
      // the pass after the last batch starts from the top again and catches anything that changed
      // meanwhile, so the library is only gone through in full once per sync, not once per batch.
      const midway = UUID.test(token.after ?? '') ? token.after : undefined
      // Nothing about the library changed since a sync that sent everything: skip going through it.
      const mark = midway ? null : await lib.mark(settings, access)
      const unchanged = Boolean(mark && token.seen === mark.value)
      if (!midway && !unchanged) {
        // Books that left the library (or the device's libraries) are removed from the Kobo.
        const gone = await lib.removed(deviceId, settings, access)
        for (const row of gone) results.push({ ChangedEntitlement: { BookEntitlement: entitlement(row.holdingId, row.createdAt, now, true) } })
        for (const ids of chunks(gone.map((g) => g.id))) await KoboSyncedBook.destroy({ where: { id: { [Op.in]: ids } } })
      }

      const next = unchanged ? { books: [], more: false, last: undefined } : await lib.pending(deviceId, settings, access, BATCH, midway)
      const batch = next.books
      // More in this pass, or a pass from the top still to come.
      const more = next.more || Boolean(midway)
      token.after = next.more ? next.last : undefined
      token.seen = mark && !next.more && (unchanged || mark.settled) ? mark.value : undefined
      const inBatch = new Set(batch.map((b) => b.holdingId))
      const sentStates = new Set<string>()
      const statesSince = new Date(token.statesAt)
      /** Of these books, the ones the Kobo has or is being sent now. */
      const onKobo = async (holdingIds: string[]) => new Set([...(await lib.onDevice(deviceId, holdingIds)), ...holdingIds.filter((h) => inBatch.has(h))])

      await adoptOtherProgress(userId, statesSince, onKobo)

      // Read and saved for the whole batch at once: a query per book made a first sync slow.
      const works = await lib.works(batch.map((b) => b.workId))
      const stateRows = await KoboReadingState.findAll({ where: { userId, holdingId: { [Op.in]: batch.map((b) => b.holdingId) } } })
      const stateOf = new Map(stateRows.map((s) => [s.get('holdingId') as string, s]))
      const added: { deviceId: string; holdingId: string; syncedAt: Date; archived: boolean }[] = []
      const resent: string[] = []
      for (const book of batch) {
        const entry: Record<string, unknown> = {
          BookEntitlement: entitlement(book.holdingId, book.createdAt, book.changedAt),
          BookMetadata: await metadata(works.get(book.workId), book, urlBase(req), settings.kepub !== false)
        }
        const state = stateOf.get(book.holdingId)
        if (state) {
          entry.ReadingState = stateJson(state)
          sentStates.add(book.holdingId)
        }
        results.push(book.syncedId ? { ChangedEntitlement: entry } : { NewEntitlement: entry })
        if (book.syncedId) resent.push(book.syncedId)
        else added.push({ deviceId, holdingId: book.holdingId, syncedAt: now, archived: false })
      }
      if (resent.length) await KoboSyncedBook.update({ syncedAt: now }, { where: { id: { [Op.in]: resent } } })
      // Two syncs of one device at once would both add the same book; the second add is dropped.
      if (added.length) {
        try {
          await KoboSyncedBook.bulkCreate(added)
        } catch (err) {
          if (!(err instanceof UniqueConstraintError)) throw err
          for (const row of added) await KoboSyncedBook.findOrCreate({ where: { deviceId, holdingId: row.holdingId }, defaults: row }).catch(() => undefined)
        }
      }

      // Reading states that changed since the last sync, for books the Kobo already has.
      const states = await KoboReadingState.findAll({ where: { userId, updatedAt: { [Op.gt]: statesSince } }, order: [['updatedAt', 'ASC']] })
      const has = await onKobo(states.map((s) => s.get('holdingId') as string))
      let statesAt = statesSince
      for (const s of states) {
        const holdingId = s.get('holdingId') as string
        const at = s.get('updatedAt') as Date
        if (at > statesAt) statesAt = at
        if (sentStates.has(holdingId) || !has.has(holdingId)) continue
        results.push({ ChangedReadingState: { ReadingState: stateJson(s) } })
      }
      token.statesAt = statesAt.toISOString()

      const headers: Record<string, string> = {}
      if (more) headers['x-kobo-sync'] = 'continue'
      else if (proxyOn(req)) {
        // Store purchases are merged in once our own books are all across.
        try {
          const upstream = await storeFetch(req, token.store ? { [SYNC_TOKEN]: token.store } : {}, `${storeBase()}/v1/library/sync`)
          if (upstream.ok) {
            const storeResults = (await upstream.json()) as unknown
            if (Array.isArray(storeResults)) results.push(...storeResults)
            token.store = upstream.headers.get(SYNC_TOKEN) ?? token.store
            if (upstream.headers.get('x-kobo-sync') === 'continue') headers['x-kobo-sync'] = 'continue'
          }
        } catch (err) {
          console.error('kobo: store sync failed', err instanceof Error ? err.message : err)
        }
      }
      headers[SYNC_TOKEN] = writeToken(token)
      for (const [k, v] of Object.entries(headers)) res.setHeader(k, v)
      res.type('application/json; charset=utf-8').send(JSON.stringify(results))
    })
  )

  const ownBook = async (req: Request) => {
    const id = String(req.params.id)
    if (!UUID.test(id)) return null
    const eligible = await lib.eligible(settingsOf(req.device!), id, cachedAccess(req))
    return eligible.get(id) ?? null
  }

  r.get(
    '/v1/library/:id/metadata',
    wrap(async (req, res) => {
      const book = await ownBook(req)
      if (!book) return passThrough(req, res)
      res.json([await metadata((await lib.works([book.workId])).get(book.workId), book, urlBase(req), settingsOf(req.device!).kepub !== false)])
    })
  )

  r.get(
    '/v1/library/:id/state',
    wrap(async (req, res) => {
      const book = await ownBook(req)
      if (!book) return passThrough(req, res)
      const userId = req.device!.get('userId') as string
      const [state] = await KoboReadingState.findOrCreate({ where: { userId, holdingId: book.holdingId }, defaults: { userId, holdingId: book.holdingId, status: 'ReadyToRead' } })
      res.json([stateJson(state)])
    })
  )

  r.put(
    '/v1/library/:id/state',
    wrap(async (req, res) => {
      const book = await ownBook(req)
      if (!book) return passThrough(req, res)
      const body = parseJson(req) as { ReadingStates?: Record<string, unknown>[] } | null
      const incoming = body?.ReadingStates?.[0]
      if (!incoming || typeof incoming !== 'object') return void res.status(400).json({ error: "The request has no 'ReadingStates'" })
      const userId = req.device!.get('userId') as string
      const [state] = await KoboReadingState.findOrCreate({ where: { userId, holdingId: book.holdingId }, defaults: { userId, holdingId: book.holdingId, status: 'ReadyToRead' } })
      const result: Record<string, unknown> = { EntitlementId: book.holdingId }
      const changes: Record<string, unknown> = {}

      const bookmark = incoming.CurrentBookmark as Record<string, unknown> | undefined
      if (bookmark) {
        const percent = (v: unknown) => (Number.isFinite(Number(v)) ? Math.min(100, Math.max(0, Number(v))) : undefined)
        if (bookmark.ProgressPercent != null && percent(bookmark.ProgressPercent) !== undefined) changes.progressPercent = percent(bookmark.ProgressPercent)
        if (bookmark.ContentSourceProgressPercent != null && percent(bookmark.ContentSourceProgressPercent) !== undefined) changes.contentSourceProgressPercent = percent(bookmark.ContentSourceProgressPercent)
        const loc = bookmark.Location as Record<string, unknown> | undefined
        if (loc) Object.assign(changes, { locationValue: loc.Value ?? null, locationType: loc.Type ?? null, locationSource: loc.Source ?? null })
        result.CurrentBookmarkResult = { Result: 'Success' }
      }
      const stats = incoming.Statistics as Record<string, unknown> | undefined
      const spentBefore = (state.get('spentReadingMinutes') as number | null) ?? 0
      const syncedBefore = (state.get('updatedAt') as Date).getTime()
      if (stats) {
        if (stats.SpentReadingMinutes != null) changes.spentReadingMinutes = Math.round(Number(stats.SpentReadingMinutes)) || 0
        if (stats.RemainingTimeMinutes != null) changes.remainingTimeMinutes = Math.round(Number(stats.RemainingTimeMinutes)) || 0
        result.StatisticsResult = { Result: 'Success' }
      }
      const statusInfo = incoming.StatusInfo as Record<string, unknown> | undefined
      if (statusInfo?.Status && ['ReadyToRead', 'Reading', 'Finished'].includes(String(statusInfo.Status))) {
        const status = String(statusInfo.Status)
        if (status === 'Reading' && state.get('status') !== 'Reading') {
          changes.timesStartedReading = ((state.get('timesStartedReading') as number) ?? 0) + 1
          changes.lastTimeStartedReading = new Date()
        }
        changes.status = status
        result.StatusInfoResult = { Result: 'Success' }
      }
      // Saved even when nothing changed, so the new time tells other Kobos to pull it.
      changes.updatedAt = new Date()
      state.set(changes)
      await state.save({ silent: false })

      const pct = state.get('progressPercent') as number | null
      if (bookmark || changes.status) {
        const at = new Date()
        await recordProgress({
          userId,
          holdingId: book.holdingId,
          fraction: state.get('status') === 'Finished' ? 1 : (pct ?? 0) / 100,
          finished: state.get('status') === 'Finished',
          locator: JSON.stringify({ type: 'kobo', value: state.get('locationValue'), kind: state.get('locationType'), source: state.get('locationSource') }),
          device: (req.device!.get('name') as string).slice(0, 120),
          at
        })
        // The Kobo counts its own reading minutes; the new ones go into this sitting. A first sync
        // can bring a total that covers days of earlier reading, so no more is counted than the
        // time since the last sync.
        const spentNow = (state.get('spentReadingMinutes') as number | null) ?? 0
        if (spentNow > spentBefore) {
          const seconds = Math.min((spentNow - spentBefore) * 60, Math.floor((at.getTime() - syncedBefore) / 1000))
          await addMeasuredTime(userId, book.holdingId, seconds, at)
        }
      }
      result.LastModified = koboTime(state.get('updatedAt') as Date)
      result.PriorityTimestamp = result.LastModified
      res.json({ RequestResult: 'Success', UpdateResults: [result] })
    })
  )

  // Removing a book on the Kobo archives it: it stays in the library but isn't sent again.
  r.delete(
    '/v1/library/:id',
    wrap(async (req, res) => {
      const book = await ownBook(req)
      if (!book) return passThrough(req, res)
      const deviceId = req.device!.get('id') as string
      const [row] = await KoboSyncedBook.findOrCreate({ where: { deviceId, holdingId: book.holdingId }, defaults: { deviceId, holdingId: book.holdingId, syncedAt: new Date(), archived: true } })
      await row.update({ archived: true })
      res.status(204).end()
    })
  )

  r.get(
    '/download/:id/:format',
    wrap(async (req, res) => {
      const book = await ownBook(req)
      if (!book || !existsSync(book.path)) return void res.status(404).send('Not found')
      const base = book.path.split(/[\\/]/).pop()!.replace(/\.epub$/i, '')
      if (req.params.format === 'kepub' && !/\.kepub$/i.test(base)) {
        return sendFile(res, await kepubFor(book.path), 'application/epub+zip', `${base}.kepub.epub`)
      }
      await sendFile(res, book.path, 'application/epub+zip', `${base}.epub`)
    })
  )

  const cover = wrap(async (req, res) => {
    const id = String(req.params.id)
    const book = UUID.test(id) ? await lib.eligible(settingsOf(req.device!), id, cachedAccess(req)).then((m) => m.get(id)) : undefined
    const found = book ? await coverFor(book.path) : null
    if (found) {
      res.setHeader('Cache-Control', 'private, max-age=86400')
      return void res.type(found.type).sendFile(found.path, { dotfiles: 'allow' })
    }
    if (!book && proxyOn(req)) {
      const rest = req.path.split('/').slice(2).join('/')
      return void res.redirect(307, `https://cdn.kobo.com/book-images/${encodeURIComponent(id)}/${rest}`)
    }
    res.status(404).end()
  })
  r.get('/:id/:w/:h/:greyscale/image.jpg', cover)
  r.get('/:id/:w/:h/:quality/:greyscale/image.jpg', cover)

  r.all('/{*rest}', wrap(passThrough))
  return r
}
