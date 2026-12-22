import type { SourceChapter, SourceSeries } from '@biblionox/sdk'
import { Op, type Sequelize } from 'sequelize'
import { normalise } from '../acquisition/release.js'
import {
  ComicChapter,
  ComicFollow,
  Library,
  MONITOR_MODES,
  Series,
  Setting,
  SourceConnection,
  type ChapterStatus,
  type FollowInfo,
  type GroupPrefs,
  type MonitorMode
} from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import type { Access } from '../auth/access.js'
import { visibleChapters } from '../auth/listed.js'
import { chooseReleases, mergePrefs, type ChapterRow } from './groups.js'
import { readChapterNumber } from './numbers.js'
import { nextCheckAt, radarFor, type Radar } from './radar.js'
import { callSource } from './sources.js'
import { inTurn } from '../jobs/turns.js'

export const GROUPS_SETTING = 'comics.groups'

export async function globalGroups(): Promise<GroupPrefs> {
  const raw = (await Setting.findByPk(GROUPS_SETTING))?.get('value') as string | undefined
  try {
    return raw ? (JSON.parse(raw) as GroupPrefs) : {}
  } catch {
    return {}
  }
}

export function cleanGroups(input: unknown): GroupPrefs {
  const g = (input ?? {}) as GroupPrefs
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()).slice(0, 50) : [])
  const patience = Number(g.patienceDays ?? 0)
  if (!Number.isFinite(patience) || patience < 0 || patience > 60) throw new Error('Patience must be between 0 and 60 days')
  return { prefer: list(g.prefer), block: list(g.block), patienceDays: Math.round(patience) }
}

export async function saveGlobalGroups(input: unknown) {
  const groups = cleanGroups(input)
  await Setting.upsert({ key: GROUPS_SETTING, value: JSON.stringify(groups) })
  return groups
}

export const infoOf = (s: SourceSeries, extra: Partial<FollowInfo> = {}): FollowInfo => ({
  coverUrl: s.coverUrl,
  authors: s.authors?.filter(Boolean),
  artists: s.artists?.filter(Boolean),
  description: s.description,
  genres: s.genres,
  status: s.status,
  url: s.url,
  ...extra
})

const isFinished = (info: FollowInfo) => info.status === 'completed' || info.status === 'cancelled'

/** The library's series record a followed series files its chapters under (found by name, or added). */
async function seriesRecord(title: string) {
  const all = await Series.findAll({ where: { kind: 'series', name: title } })
  const match = all.find((s) => normalise(s.get('name') as string) === normalise(title))
  return match ?? Series.create({ name: title, kind: 'series', monitored: true })
}

export interface ComicFollowInput {
  connectionId: string
  catalogueId: string
  seriesKey: string
  libraryId?: string | null
  monitor?: MonitorMode
  groups?: GroupPrefs
  smartChecks?: boolean
  createdBy?: string | null
}

export async function createComicFollow(host: PluginHost, input: ComicFollowInput) {
  const connection = await SourceConnection.findByPk(input.connectionId)
  if (!connection) throw new Error('Source not found')
  if (!input.catalogueId || !input.seriesKey) throw new Error('Pick a series to follow')
  const monitor = input.monitor ?? 'all'
  if (!MONITOR_MODES.includes(monitor)) throw new Error('Monitor must be all, new or none')
  if (input.libraryId) {
    const lib = await Library.findByPk(input.libraryId)
    if (!lib || !['comics', 'manga'].includes(lib.get('type') as string)) throw new Error('Pick a comics or manga library')
  }
  const existing = await ComicFollow.findOne({ where: { connectionId: input.connectionId, catalogueId: input.catalogueId, seriesKey: input.seriesKey } })
  if (existing) return existing
  const details = await callSource<SourceSeries>(host, connection, 'series', input.catalogueId, input.seriesKey)
  if (!details?.title) throw new Error('The source returned no details for this series')
  const catalogues = await callSource<{ id: string; name: string; lang?: string }[]>(host, connection, 'catalogues').catch(() => [])
  const cat = catalogues.find((c) => c.id === input.catalogueId)
  const series = await seriesRecord(details.title)
  return ComicFollow.create({
    connectionId: input.connectionId,
    catalogueId: input.catalogueId,
    seriesKey: input.seriesKey,
    title: details.title,
    info: infoOf(details, { lang: cat?.lang, catalogueName: cat?.name }),
    seriesId: series.get('id'),
    libraryId: input.libraryId ?? null,
    monitor,
    groups: cleanGroups(input.groups),
    smartChecks: input.smartChecks ?? true,
    nextCheckAt: new Date(),
    createdBy: input.createdBy ?? null
  })
}

export async function updateComicFollow(id: string, input: Partial<Pick<ComicFollowInput, 'libraryId' | 'monitor' | 'groups' | 'smartChecks'>>) {
  const follow = await ComicFollow.findByPk(id)
  if (!follow) throw new Error('Followed series not found')
  const fields: Record<string, unknown> = {}
  if (input.monitor !== undefined) {
    if (!MONITOR_MODES.includes(input.monitor)) throw new Error('Monitor must be all, new or none')
    fields.monitor = input.monitor
  }
  if (input.groups !== undefined) fields.groups = cleanGroups(input.groups)
  if (input.smartChecks !== undefined) fields.smartChecks = !!input.smartChecks
  if (input.libraryId !== undefined) fields.libraryId = input.libraryId || null
  follow.set(fields)
  await follow.save()
  // Switching to "all" wants the chapters seen so far too.
  if (input.monitor === 'all') await ComicChapter.update({ status: 'wanted', reason: null }, { where: { followId: id, status: 'new' } })
  if (input.monitor === 'none') await ComicChapter.update({ status: 'new', reason: null }, { where: { followId: id, status: { [Op.in]: ['wanted', 'waiting'] } } })
  if (input.groups !== undefined || input.monitor !== undefined) await applyGroups(follow)
  return follow
}

/** Release times for the radar: the first time each chapter number appeared. */
async function releaseTimes(followId: string) {
  const rows = await ComicChapter.findAll({ where: { followId }, attributes: ['number', 'chapterKey', 'uploadedAt', 'foundAt'] })
  const first = new Map<string, number>()
  for (const r of rows) {
    const k = r.get('number') === null ? `key:${r.get('chapterKey')}` : `n:${r.get('number')}`
    const t = ((r.get('uploadedAt') as Date | null) ?? (r.get('foundAt') as Date)).getTime()
    first.set(k, Math.min(first.get(k) ?? Infinity, t))
  }
  return [...first.values()].map((t) => new Date(t))
}

export async function radarOf(follow: ComicFollow, now = new Date()): Promise<Radar> {
  return radarFor(await releaseTimes(follow.get('id') as string), { now, finished: isFinished(follow.get('info') as FollowInfo) })
}

/** Re-runs the scanlator rules over the series' open chapters. */
export async function applyGroups(follow: ComicFollow, now = new Date()) {
  const rows = await ComicChapter.findAll({ where: { followId: follow.get('id') } })
  const prefs = mergePrefs(follow.get('groups') as GroupPrefs, await globalGroups())
  const view: ChapterRow[] = rows.map((r) => ({
    id: r.get('id') as string,
    key: r.get('chapterKey') as string,
    number: (r.get('number') as number | null) ?? null,
    scanlator: (r.get('scanlator') as string | null) ?? null,
    status: r.get('status') as ChapterStatus,
    foundAt: r.get('foundAt') as Date
  }))
  const changes = chooseReleases(view, prefs, now)
  for (const r of rows) {
    const c = changes.get(r.get('id') as string)
    if (!c) continue
    r.set({ status: c.status, reason: c.reason })
    await r.save()
  }
  return rows.filter((r) => r.get('status') === 'wanted').map((r) => r.get('id') as string)
}

function toRow(c: SourceChapter) {
  const n = readChapterNumber(c.name ?? '', c.number)
  const uploaded = c.uploadedAt ? new Date(c.uploadedAt) : null
  return {
    name: (c.name || (n.text ? `Chapter ${n.text}` : 'Chapter')).slice(0, 500),
    number: n.number ?? null,
    numberText: n.text ?? null,
    volume: c.volume ?? n.volume ?? null,
    scanlator: c.scanlator?.trim().slice(0, 255) || null,
    url: c.url ?? null,
    uploadedAt: uploaded && Number.isFinite(uploaded.getTime()) && uploaded.getTime() > 0 ? uploaded : null,
    pageCount: c.pageCount ?? null
  }
}

/**
 * Asks the source for the series' chapters, records new ones, applies the follow's monitoring
 * and scanlator rules, refreshes the series details now and then, and plans the next check.
 * Returns the chapters that are ready to download.
 */
export function checkFollow(host: PluginHost, followId: string, now = new Date()): Promise<{ found: number; ready: string[] }> {
  // The hourly round and "check now" can meet on one series.
  return inTurn(`follow:${followId}`, () => checkOne(host, followId, now))
}

async function checkOne(host: PluginHost, followId: string, now: Date): Promise<{ found: number; ready: string[] }> {
  const follow = await ComicFollow.findByPk(followId)
  if (!follow) throw new Error('Followed series not found')
  const connection = await SourceConnection.findByPk(follow.get('connectionId') as string)
  if (!connection) throw new Error('The source of this series was removed')
  const firstCheck = !follow.get('lastCheckedAt')
  let chapters: SourceChapter[]
  try {
    chapters = (await callSource<SourceChapter[]>(host, connection, 'chapters', follow.get('catalogueId'), follow.get('seriesKey'))) ?? []
    // Details change rarely; refresh them about once a day so a finished series is noticed.
    const last = follow.get('lastCheckedAt') as Date | null
    if (!last || now.getTime() - last.getTime() > 20 * 3_600_000) {
      const details = await callSource<SourceSeries>(host, connection, 'series', follow.get('catalogueId'), follow.get('seriesKey')).catch(() => null)
      if (details?.title) follow.set('info', { ...(follow.get('info') as FollowInfo), ...infoOf(details) })
    }
  } catch (err) {
    const failures = (follow.get('checkFailures') as number) + 1
    follow.set({ checkFailures: failures, lastError: (err as Error).message, lastCheckedAt: now, nextCheckAt: nextCheckAt({ smart: true, radar: await radarOf(follow, now), lastFoundAt: null, failures, now }) })
    await follow.save()
    throw err
  }

  const known = new Map((await ComicChapter.findAll({ where: { followId } })).map((r) => [r.get('chapterKey') as string, r]))
  const monitor = follow.get('monitor') as MonitorMode
  let found = 0
  for (const c of chapters) {
    if (!c?.key) continue
    const row = toRow(c)
    const existing = known.get(c.key)
    if (existing) {
      // Sources fix names and numbers after the fact; keep them current.
      const changed = ['name', 'number', 'numberText', 'volume', 'scanlator', 'url', 'pageCount'].some((k) => existing.get(k) !== (row as Record<string, unknown>)[k])
      if (changed) {
        existing.set(row)
        await existing.save()
      }
      continue
    }
    const wanted = monitor === 'all' || (monitor === 'new' && !firstCheck)
    await ComicChapter.create({ followId, chapterKey: c.key.slice(0, 500), ...row, foundAt: now, status: wanted ? 'wanted' : 'new' })
    found++
  }
  const ready = monitor === 'none' ? [] : await applyGroups(follow, now)
  if (found && !firstCheck) follow.set('lastFoundAt', now)
  else if (firstCheck && chapters.length) follow.set('lastFoundAt', now)
  const radar = await radarOf(follow, now)
  follow.set({
    lastCheckedAt: now,
    checkFailures: 0,
    lastError: null,
    nextCheckAt: nextCheckAt({ smart: follow.get('smartChecks') as boolean, radar, lastFoundAt: (follow.get('lastFoundAt') as Date | null) ?? null, now })
  })
  await follow.save()
  return { found, ready }
}

export async function followJson(f: ComicFollow, now = new Date()) {
  const counts: Record<string, number> = {}
  for (const r of await ComicChapter.findAll({ where: { followId: f.get('id') }, attributes: ['status'] })) counts[r.get('status') as string] = (counts[r.get('status') as string] ?? 0) + 1
  const connection = await SourceConnection.findByPk(f.get('connectionId') as string)
  return {
    id: f.get('id') as string,
    connectionId: f.get('connectionId') as string,
    sourceName: (connection?.get('name') as string) ?? '(removed)',
    catalogueId: f.get('catalogueId') as string,
    seriesKey: f.get('seriesKey') as string,
    title: f.get('title') as string,
    info: f.get('info') as FollowInfo,
    seriesId: (f.get('seriesId') as string | null) ?? null,
    libraryId: (f.get('libraryId') as string | null) ?? null,
    monitor: f.get('monitor') as MonitorMode,
    groups: f.get('groups') as GroupPrefs,
    smartChecks: f.get('smartChecks') as boolean,
    lastCheckedAt: (f.get('lastCheckedAt') as Date | null) ?? null,
    nextCheckAt: (f.get('nextCheckAt') as Date | null) ?? null,
    lastFoundAt: (f.get('lastFoundAt') as Date | null) ?? null,
    lastError: (f.get('lastError') as string | null) ?? null,
    counts,
    radar: await radarOf(f, now)
  }
}

export function chapterJson(r: ComicChapter) {
  return {
    id: r.get('id') as string,
    followId: r.get('followId') as string,
    key: r.get('chapterKey') as string,
    name: r.get('name') as string,
    number: (r.get('number') as number | null) ?? null,
    numberText: (r.get('numberText') as string | null) ?? null,
    volume: (r.get('volume') as string | null) ?? null,
    scanlator: (r.get('scanlator') as string | null) ?? null,
    url: (r.get('url') as string | null) ?? null,
    uploadedAt: (r.get('uploadedAt') as Date | null) ?? null,
    foundAt: r.get('foundAt') as Date,
    status: r.get('status') as ChapterStatus,
    reason: (r.get('reason') as string | null) ?? null,
    error: (r.get('error') as string | null) ?? null,
    pageCount: (r.get('pageCount') as number | null) ?? null,
    workId: (r.get('workId') as string | null) ?? null,
    holdingId: (r.get('holdingId') as string | null) ?? null,
    downloadedAt: (r.get('downloadedAt') as Date | null) ?? null
  }
}

/** Chapters of a series, newest number first. */
export async function chaptersOf(followId: string, access: Access) {
  const rows = await visibleChapters(access, await ComicChapter.findAll({ where: { followId } }))
  return rows
    .map(chapterJson)
    .sort((a, b) => (b.number ?? -1) - (a.number ?? -1) || new Date(b.foundAt).getTime() - new Date(a.foundAt).getTime() || a.key.localeCompare(b.key))
}

/** Removes a follow. Files already in the library stay; only the tracking goes. */
export async function removeComicFollow(sequelize: Sequelize, id: string) {
  await sequelize.transaction(async (transaction) => {
    await ComicChapter.destroy({ where: { followId: id }, transaction })
    await ComicFollow.destroy({ where: { id }, transaction })
  })
}
