import { aboutInLanguage } from '../i18n/about.js'
import express, { type Request, type Router } from 'express'
import { Op } from 'sequelize'
import { accessFor, requestAccess, type Access } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { listedVisible, needLibrary, visibleDownloads, visibleFollows, visibleWanted } from '../auth/listed.js'
import { clearFallback, setFallback } from '../acquisition/order.js'
import { addFromList, previewList } from '../acquisition/reading-list.js'
import { linkRequest } from '../acquisition/arrivals.js'
import { calendarEntries, calendarToken, toIcs, userForCalendarToken } from '../acquisition/calendar.js'
import { connectionJson, connectionTypes, saveConnection, testConnection, type ConnectionKind, type FoundRelease } from '../acquisition/connections.js'
import { failDownload, grab, searchWanted, type SearchOutcome } from '../acquisition/engine.js'
import { createFollow, followJson, followEdition, wantOther } from '../acquisition/follow.js'
import { M4B_BITRATE_SETTING, MP3_TO_M4B_SETTING } from '../acquisition/import.js'
import { FOLLOWS_JOB, IMPORT_JOB, SEARCH_JOB } from '../acquisition/jobs.js'
import { STALL_HOURS_SETTING, stallHours, TRIES_SETTING, triesPerWeek } from '../acquisition/retry.js'
import { syncProwlarr } from '../acquisition/prowlarr.js'
import { customPattern, DEFAULT_RULES, type CustomFormat, type ProfileRules } from '../acquisition/release.js'
import { approveRequest, AUTO_APPROVE_SETTING, autoApproveRoles, createRequest, declineRequest, quotaFor, quotaUsage, QUOTA_SETTING, requestJson } from '../acquisition/requests.js'
import { liveSettings } from '../acquisition/connections.js'
import { today, want, wantedJson } from '../acquisition/wanted.js'
import { matchBook } from '../library/match.js'
import { providerOrder } from '../library/providers.js'
import { APP_NAME } from '../meta.js'
import {
  ACQUIRE_FORMATS,
  BlocklistEntry,
  BookRequest,
  ClientConnection,
  Download,
  Follow,
  IndexerConnection,
  QualityProfile,
  Setting,
  User,
  WantedItem,
  WANTED_STATUSES,
  type AcquireFormat
} from '../model/index.js'
import type { V2Services } from './v2.js'
import { adminOnly, memberOnly, publicUrl, wrap } from './util.js'

const isFormat = (f: unknown): f is AcquireFormat => typeof f === 'string' && (ACQUIRE_FORMATS as readonly string[]).includes(f)
const isDate = (d: unknown): d is string => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)

/** The row a request names, when this person may see it. */
async function wantedRow(req: Request) {
  const row = await WantedItem.findByPk(String(req.params.id))
  return row && (await visibleWanted(await requestAccess(req), [row]))[0]
}
async function downloadRow(req: Request) {
  const row = await Download.findByPk(String(req.params.id))
  return row && (await visibleDownloads(await requestAccess(req), [row]))[0]
}
async function followRow(req: Request) {
  const row = await Follow.findByPk(String(req.params.id))
  return row && (await visibleFollows(await requestAccess(req), [row]))[0]
}

/** Interactive search results, kept briefly so a grab sends exactly what was shown. */
const recentSearches = new Map<string, { at: number; releases: Map<string, { release: FoundRelease; score: number }> }>()
const SEARCH_TTL = 30 * 60_000
function remember(wantedId: string, outcome: SearchOutcome) {
  for (const [k, v] of recentSearches) if (Date.now() - v.at > SEARCH_TTL) recentSearches.delete(k)
  recentSearches.set(wantedId, { at: Date.now(), releases: new Map(outcome.decisions.map((d) => [`${d.release.indexerId}|${d.release.guid}`, { release: d.release, score: d.score }])) })
}

const downloadJson = (d: Download) => ({
  id: d.get('id'),
  wantedId: d.get('wantedId') ?? null,
  workId: d.get('workId') ?? null,
  format: d.get('format'),
  title: d.get('title'),
  protocol: d.get('protocol'),
  status: d.get('status'),
  progress: d.get('progress'),
  error: d.get('error') ?? null,
  report: d.get('report'),
  origin: d.get('origin'),
  indexerId: d.get('indexerId') ?? null,
  clientId: d.get('clientId'),
  holdingId: d.get('holdingId') ?? null,
  createdAt: d.get('createdAt'),
  updatedAt: d.get('updatedAt')
})

const profileJson = (p: QualityProfile) => ({ id: p.get('id'), name: p.get('name'), kind: p.get('kind'), rules: p.get('rules'), isDefault: p.get('isDefault') })

function cleanRules(input: unknown, kind: AcquireFormat): ProfileRules {
  const r = (input ?? {}) as Record<string, unknown>
  const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : undefined)
  const num = (v: unknown) => (v === null || v === undefined || v === '' ? undefined : Number.isFinite(Number(v)) ? Number(v) : undefined)
  const formats = list(r.formats)?.map((f) => f.toLowerCase()) ?? DEFAULT_RULES[kind].formats
  if (!formats.length) throw new Error('A profile needs at least one format')
  return {
    formats,
    minSizeMb: num(r.minSizeMb),
    maxSizeMb: num(r.maxSizeMb),
    minSeeders: num(r.minSeeders),
    required: list(r.required),
    forbidden: list(r.forbidden),
    preferred: Array.isArray(r.preferred) ? (r.preferred as { term?: unknown; score?: unknown }[]).filter((p) => p.term).map((p) => ({ term: String(p.term), score: Number(p.score) || 0 })) : undefined,
    languages: list(r.languages)?.map((l) => l.toLowerCase()),
    unabridgedOnly: r.unabridgedOnly === undefined ? undefined : !!r.unabridgedOnly,
    minScore: num(r.minScore),
    allowPacks: r.allowPacks === undefined ? undefined : !!r.allowPacks,
    customFormats: cleanCustomFormats(r.customFormats),
    delay: cleanDelay(r.delay)
  }
}

function cleanCustomFormats(input: unknown): CustomFormat[] | undefined {
  if (input === undefined || input === null) return undefined
  if (!Array.isArray(input)) throw new Error('Custom formats must be a list')
  return (input as Record<string, unknown>[]).map((f) => {
    const name = String(f?.name ?? '').trim()
    const pattern = String(f?.pattern ?? '').trim()
    if (!name || !pattern) throw new Error('Each custom format needs a name and a pattern')
    if (!customPattern(pattern)) throw new Error(`"${name}" isn't a valid pattern`)
    return { name: name.slice(0, 60), pattern, score: Math.round(Number(f.score) || 0), ...(f.reject ? { reject: true } : {}) }
  })
}

function cleanDelay(input: unknown): ProfileRules['delay'] {
  if (!input || typeof input !== 'object') return undefined
  const d = input as Record<string, unknown>
  const out: NonNullable<ProfileRules['delay']> = {}
  for (const k of ['torrent', 'usenet', 'soulseek', 'direct', 'bypassScore'] as const) {
    const v = d[k]
    if (v === undefined || v === null || v === '') continue
    const n = Number(v)
    if (!Number.isFinite(n) || (k !== 'bypassScore' && n < 0)) throw new Error(`Delay for ${k} must be a number of minutes`)
    out[k] = k === 'bypassScore' ? Math.round(n) : Math.min(Math.round(n), 30 * 24 * 60)
  }
  return Object.keys(out).length ? out : undefined
}

export function acquisitionRouter(services: V2Services): Router {
  const r = express.Router()
  const read = [express.json({ limit: '1mb' }), requireUser]
  const member = [...read, memberOnly]
  const admin = [...read, adminOnly]
  const host = () => {
    if (!services.plugins) throw new Error('Plugins are not available')
    return services.plugins
  }
  const queue = () => {
    if (!services.queue) throw new Error('Job queue is not running')
    return services.queue
  }
  const sequelize = () => Follow.sequelize!
  const uid = (req: Request) => req.user!.get('id') as string

  // Connections: indexers and download clients.
  for (const [kind, path, Model] of [
    ['indexer', 'indexers', IndexerConnection],
    ['client', 'clients', ClientConnection]
  ] as const) {
    const k = kind as ConnectionKind
    r.get(`/acquisition/${path}/types`, ...admin, wrap(async (req, res) => res.json(aboutInLanguage(req, { types: await connectionTypes(k) }))))
    r.get(
      `/acquisition/${path}`,
      ...admin,
      wrap(async (_req, res) => {
        const rows = await (Model as typeof IndexerConnection).findAll({ order: [['priority', 'ASC'], ['name', 'ASC']] })
        res.json({ [path]: await Promise.all(rows.map((c) => connectionJson(c, k))) })
      })
    )
    r.post(`/acquisition/${path}`, ...admin, wrap(async (req, res) => res.status(201).json(await connectionJson(await saveConnection(k, req.body ?? {}), k))))
    r.put(`/acquisition/${path}/:id`, ...admin, wrap(async (req, res) => res.json(await connectionJson(await saveConnection(k, req.body ?? {}, String(req.params.id)), k))))
    r.delete(
      `/acquisition/${path}/:id`,
      ...admin,
      wrap(async (req, res) => {
        if (k === 'client' && (await Download.count({ where: { clientId: String(req.params.id), status: { [Op.in]: ['sent', 'downloading', 'completed', 'importing'] } } })))
          throw new Error('This client still has downloads in progress')
        await (Model as typeof IndexerConnection).destroy({ where: { id: String(req.params.id) } })
        res.status(204).end()
      })
    )
    r.post(
      `/acquisition/${path}/:id/test`,
      ...admin,
      wrap(async (req, res) => {
        const c = await (Model as typeof IndexerConnection).findByPk(String(req.params.id))
        if (!c) return void res.status(404).json({ error: 'Connection not found' })
        res.json(await testConnection(host(), k, c))
      })
    )
  }

  r.post(
    '/acquisition/prowlarr-sync',
    ...admin,
    wrap(async (req, res) => res.json(await syncProwlarr(String(req.body?.url ?? ''), String(req.body?.apiKey ?? ''))))
  )

  // Quality profiles.
  r.get(
    '/acquisition/profiles',
    ...read,
    wrap(async (_req, res) => {
      const rows = await QualityProfile.findAll({ order: [['kind', 'ASC'], ['name', 'ASC']] })
      res.json({ profiles: rows.map(profileJson), defaults: DEFAULT_RULES })
    })
  )
  const saveProfile = async (body: Record<string, unknown>, id?: string) => {
    const existing = id ? await QualityProfile.findByPk(id) : null
    if (id && !existing) throw new Error('Profile not found')
    const kind = (existing?.get('kind') as AcquireFormat) ?? body.kind
    if (!isFormat(kind)) throw new Error('Kind must be ebook, audiobook or comic')
    const name = String(body.name ?? existing?.get('name') ?? '').trim()
    if (!name) throw new Error('A name is needed')
    const fields = { name, kind, rules: body.rules !== undefined ? cleanRules(body.rules, kind) : existing?.get('rules'), isDefault: body.isDefault ?? existing?.get('isDefault') ?? false }
    if (fields.isDefault) await QualityProfile.update({ isDefault: false }, { where: { kind, ...(id ? { id: { [Op.ne]: id } } : {}) } })
    if (existing) {
      existing.set(fields)
      await existing.save()
      return existing
    }
    return QualityProfile.create({ ...fields, rules: fields.rules ?? DEFAULT_RULES[kind] })
  }
  r.post('/acquisition/profiles', ...admin, wrap(async (req, res) => res.status(201).json(profileJson(await saveProfile(req.body ?? {})))))
  r.put('/acquisition/profiles/:id', ...admin, wrap(async (req, res) => res.json(profileJson(await saveProfile(req.body ?? {}, String(req.params.id))))))
  r.delete(
    '/acquisition/profiles/:id',
    ...admin,
    wrap(async (req, res) => {
      await QualityProfile.destroy({ where: { id: String(req.params.id) } })
      await WantedItem.update({ profileId: null }, { where: { profileId: String(req.params.id) } })
      res.status(204).end()
    })
  )

  // Settings for import and requests.
  r.get(
    '/acquisition/settings',
    ...admin,
    wrap(async (_req, res) => {
      const get = async (k: string) => (await Setting.findByPk(k))?.get('value') as string | undefined
      res.json({
        mp3ToM4b: (await get(MP3_TO_M4B_SETTING)) === 'true',
        m4bBitrate: (await get(M4B_BITRATE_SETTING)) ?? '64k',
        quota: JSON.parse((await get(QUOTA_SETTING)) ?? 'null') ?? { limit: 10, days: 7 },
        autoApprove: await autoApproveRoles(),
        stallHours: await stallHours(),
        triesPerWeek: await triesPerWeek()
      })
    })
  )
  r.put(
    '/acquisition/settings',
    ...admin,
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { mp3ToM4b?: boolean; m4bBitrate?: string; quota?: { limit: number; days: number }; autoApprove?: string[]; stallHours?: number; triesPerWeek?: number }
      for (const [value, key, max] of [
        [b.stallHours, STALL_HOURS_SETTING, 720],
        [b.triesPerWeek, TRIES_SETTING, 100]
      ] as const) {
        if (value === undefined) continue
        if (!Number.isInteger(value) || value < 0 || value > max) throw new Error(`Hours and tries must be whole numbers from 0 to ${max}`)
        await Setting.upsert({ key, value: String(value) })
      }
      // A higher limit counts from now, not from when a held book would next have been looked at.
      if (b.triesPerWeek !== undefined) await WantedItem.update({ nextSearchAt: null }, { where: { status: 'wanted' } })
      if (b.mp3ToM4b !== undefined) await Setting.upsert({ key: MP3_TO_M4B_SETTING, value: String(!!b.mp3ToM4b) })
      if (b.m4bBitrate !== undefined) {
        if (!/^\d{2,3}k$/.test(b.m4bBitrate)) throw new Error('Bitrate must look like 64k')
        await Setting.upsert({ key: M4B_BITRATE_SETTING, value: b.m4bBitrate })
      }
      if (b.quota !== undefined) {
        const limit = Math.floor(Number(b.quota.limit))
        const days = Math.floor(Number(b.quota.days))
        if (!(limit >= 0 && days >= 1)) throw new Error('The quota needs a limit of 0 or more and at least 1 day')
        await Setting.upsert({ key: QUOTA_SETTING, value: JSON.stringify({ limit, days }) })
      }
      if (b.autoApprove !== undefined) {
        const roles = (Array.isArray(b.autoApprove) ? b.autoApprove : []).filter((x) => ['admin', 'user', 'requester'].includes(x))
        await Setting.upsert({ key: AUTO_APPROVE_SETTING, value: JSON.stringify(roles) })
      }
      res.json({ saved: true })
    })
  )
  r.put(
    '/acquisition/quota/:userId',
    ...admin,
    wrap(async (req, res) => {
      const key = `${QUOTA_SETTING}.user:${String(req.params.userId)}`
      if (req.body?.limit === null) await Setting.destroy({ where: { key } })
      else {
        const limit = Math.floor(Number(req.body?.limit))
        const days = Math.floor(Number(req.body?.days ?? 7))
        if (!(limit >= 0 && days >= 1)) throw new Error('The quota needs a limit of 0 or more and at least 1 day')
        await Setting.upsert({ key, value: JSON.stringify({ limit, days }) })
      }
      res.json(await quotaFor(String(req.params.userId)))
    })
  )

  // Blocklist.
  r.get(
    '/acquisition/blocklist',
    ...admin,
    wrap(async (_req, res) => {
      const rows = await BlocklistEntry.findAll({ order: [['createdAt', 'DESC']], limit: 500 })
      res.json({ blocklist: rows.map((b) => ({ id: b.get('id'), guid: b.get('guid'), title: b.get('title'), reason: b.get('reason'), workId: b.get('workId'), createdAt: b.get('createdAt') })) })
    })
  )
  r.delete(
    '/acquisition/blocklist/:id',
    ...admin,
    wrap(async (req, res) => {
      await BlocklistEntry.destroy({ where: { id: String(req.params.id) } })
      res.status(204).end()
    })
  )

  // Follows.
  const seesOthers = (a: Access) => a.maxAge === null && !a.hiddenTags.length
  r.get(
    '/acquisition/follows',
    ...read,
    wrap(async (req, res) => {
      const access = await requestAccess(req)
      const rows = await visibleFollows(access, await Follow.findAll({ order: [['name', 'ASC']] }))
      res.json({ follows: await Promise.all(rows.map((f) => followJson(f, seesOthers(access)))) })
    })
  )
  // A listing the follow set aside, wanted after all.
  r.post(
    '/acquisition/follows/:id/others/want',
    ...member,
    wrap(async (req, res) => {
      const follow = await followRow(req)
      if (!follow || !seesOthers(await requestAccess(req))) return void res.status(404).json({ error: 'Follow not found' })
      if (follow.get('kind') === 'magazine') {
        const added = await followEdition(follow, String(req.body?.key ?? ''), uid(req))
        if (services.queue) await services.queue.enqueue(FOLLOWS_JOB, { followId: added.get('id') })
        return void res.status(202).json({ wanted: 0, followed: added.get('name') })
      }
      const ready = await wantOther(sequelize(), String(req.params.id), String(req.body?.key ?? ''))
      if (services.queue) for (const wantedId of ready) await services.queue.enqueue(SEARCH_JOB, { wantedId })
      res.status(202).json({ wanted: ready.length })
    })
  )
  r.post(
    '/acquisition/follows',
    ...member,
    wrap(async (req, res) => {
      needLibrary(await requestAccess(req), req.body?.libraryId)
      const follow = await createFollow({ ...(req.body ?? {}), createdBy: uid(req) })
      const job = services.queue ? await services.queue.enqueue(FOLLOWS_JOB, { followId: follow.get('id') }) : null
      res.status(201).json({ ...(await followJson(follow, seesOthers(await requestAccess(req)))), jobId: job?.get('id') ?? null })
    })
  )
  r.post(
    '/acquisition/follows/:id/refresh',
    ...member,
    wrap(async (req, res) => {
      if (!(await followRow(req))) return void res.status(404).json({ error: 'Follow not found' })
      const job = await queue().enqueue(FOLLOWS_JOB, { followId: String(req.params.id) })
      res.status(202).json({ jobId: job.get('id') })
    })
  )
  r.delete(
    '/acquisition/follows/:id',
    ...member,
    wrap(async (req, res) => {
      const id = String(req.params.id)
      if ((await Follow.findByPk(id)) && !(await followRow(req))) return void res.status(404).json({ error: 'Follow not found' })
      await Follow.destroy({ where: { id } })
      // Books wanted only because of this follow stop being searched for.
      await WantedItem.update({ status: 'ignored' }, { where: { followId: id, requestId: null, status: { [Op.in]: ['wanted', 'upcoming'] } } })
      res.status(204).end()
    })
  )

  // Reading lists: see what a pasted list or an exported file holds, then want the books picked.
  const listed = [express.json({ limit: '3mb' }), requireUser, memberOnly]
  const listAccess = async (req: Request) => {
    const access = await requestAccess(req)
    // What the providers list carries no age rating or tags to hold a limited account to.
    if (access.maxAge !== null || access.hiddenTags.length) throw new Error("Reading lists aren't available for accounts with age or tag limits")
    return access
  }
  r.post(
    '/acquisition/reading-list/preview',
    ...listed,
    wrap(async (req, res) => {
      if (!isFormat(req.body?.format)) throw new Error('Choose ebook, audiobook or comic')
      res.json(await previewList(services.plugins, await listAccess(req), String(req.body?.text ?? ''), req.body.format, providerOrder()))
    })
  )
  r.post(
    '/acquisition/reading-list/add',
    ...listed,
    wrap(async (req, res) => {
      const access = await listAccess(req)
      needLibrary(access, req.body?.libraryId)
      const keys = Array.isArray(req.body?.keys) ? (req.body.keys as unknown[]).map(String) : []
      const result = await addFromList(sequelize(), uid(req), keys, (req.body?.libraryId as string) || null)
      if (services.queue) for (const wantedId of result.ready) await services.queue.enqueue(SEARCH_JOB, { wantedId })
      res.status(201).json({ added: result.added })
    })
  )

  // Wanted list.
  r.get(
    '/acquisition/wanted',
    ...read,
    wrap(async (req, res) => {
      const status = typeof req.query.status === 'string' ? req.query.status.split(',').filter((s) => (WANTED_STATUSES as readonly string[]).includes(s)) : ['wanted', 'upcoming', 'grabbed']
      const rows = await WantedItem.findAll({ where: { status: { [Op.in]: status } }, order: [['releaseDate', 'DESC'], ['createdAt', 'DESC']], limit: 1000 })
      res.json({ wanted: await Promise.all((await visibleWanted(await requestAccess(req), rows)).map(wantedJson)) })
    })
  )
  r.post(
    '/acquisition/wanted',
    ...member,
    wrap(async (req, res) => {
      const { workId, format, libraryId, profileId, releaseDate, search } = (req.body ?? {}) as Record<string, unknown>
      if (typeof workId !== 'string' || !isFormat(format)) throw new Error('A book and a format are needed')
      const access = await requestAccess(req)
      needLibrary(access, libraryId)
      if (!(await listedVisible(access, [{ workId, libraryId: (libraryId as string) ?? null }]))[0]) throw new Error('Book not found')
      const row = await want({ workId, format, libraryId: (libraryId as string) ?? null, profileId: (profileId as string) ?? null, releaseDate: isDate(releaseDate) ? releaseDate : null })
      if (search !== false && row.get('status') === 'wanted' && services.queue) await services.queue.enqueue(SEARCH_JOB, { wantedId: row.get('id') })
      res.status(201).json(await wantedJson(row))
    })
  )
  r.patch(
    '/acquisition/wanted/:id',
    ...member,
    wrap(async (req, res) => {
      const row = await wantedRow(req)
      if (!row) return void res.status(404).json({ error: 'Not on the wanted list' })
      const b = (req.body ?? {}) as Record<string, unknown>
      if (b.status !== undefined) {
        if (!['wanted', 'ignored'].includes(String(b.status))) throw new Error('Status can be set to wanted or ignored')
        const date = row.get('releaseDate') as string | null
        row.set({ status: b.status === 'ignored' ? 'ignored' : date && date > today() ? 'upcoming' : 'wanted', failures: 0, nextSearchAt: null, ...(b.status === 'wanted' ? { preferId: null, holdHours: null, holdFrom: null } : {}) })
      }
      if (b.profileId !== undefined) row.set('profileId', b.profileId || null)
      needLibrary(await requestAccess(req), b.libraryId)
      if (b.libraryId !== undefined) row.set('libraryId', b.libraryId || null)
      if (b.releaseDate !== undefined) row.set('releaseDate', isDate(b.releaseDate) ? b.releaseDate : null)
      await row.save()
      if (b.fallback === null) await clearFallback(row)
      else if (b.fallback !== undefined) {
        const f = b.fallback as { format?: unknown; hours?: unknown }
        const second = await setFallback(row, f.format as AcquireFormat, Number(f.hours))
        // Looked at again when its hours are up, rather than at the next round after that.
        if (services.queue) await services.queue.enqueue(SEARCH_JOB, { wantedId: second.get('id') }, { runAfter: new Date(Date.now() + Number(f.hours) * 3_600_000 + 60_000) })
      }
      res.json(await wantedJson(row))
    })
  )
  r.post(
    '/acquisition/wanted/:id/search',
    ...member,
    wrap(async (req, res) => {
      if (!(await wantedRow(req))) return void res.status(404).json({ error: 'Not on the wanted list' })
      const job = await queue().enqueue(SEARCH_JOB, { wantedId: String(req.params.id), manual: true })
      res.status(202).json({ jobId: job.get('id') })
    })
  )
  // Interactive search: every release with its score and the reasons it would be passed over.
  r.get(
    '/acquisition/wanted/:id/releases',
    ...member,
    wrap(async (req, res) => {
      if (!(await wantedRow(req))) return void res.status(404).json({ error: 'Not on the wanted list' })
      const outcome = await searchWanted(host(), String(req.params.id), { interactive: true })
      remember(String(req.params.id), outcome)
      res.json({
        errors: outcome.errors,
        releases: outcome.decisions.map((d) => ({
          key: `${d.release.indexerId}|${d.release.guid}`,
          title: d.release.title,
          indexer: d.release.indexerName,
          protocol: d.release.protocol,
          size: d.release.size ?? null,
          seeders: d.release.seeders ?? null,
          publishedAt: d.release.publishedAt ?? null,
          infoUrl: d.release.infoUrl ?? null,
          score: d.score,
          match: Math.round(d.match * 100) / 100,
          breakdown: d.breakdown,
          rejections: d.rejections,
          fileTypes: d.parsed.fileTypes,
          language: d.parsed.language ?? null
        }))
      })
    })
  )
  r.post(
    '/acquisition/wanted/:id/grab',
    ...member,
    wrap(async (req, res) => {
      const id = String(req.params.id)
      const row = await wantedRow(req)
      if (!row) return void res.status(404).json({ error: 'Not on the wanted list' })
      const hit = recentSearches.get(id)?.releases.get(String(req.body?.key ?? ''))
      if (!hit) throw new Error('Search again; that result is no longer known')
      const download = await grab(host(), { release: hit.release, workId: row.get('workId') as string, format: row.get('format') as AcquireFormat, wantedId: id, origin: 'manual', score: hit.score })
      res.status(201).json(downloadJson(download))
    })
  )

  // Downloads.
  r.get(
    '/acquisition/downloads',
    ...read,
    wrap(async (req, res) => {
      const status = typeof req.query.status === 'string' ? req.query.status.split(',') : undefined
      const rows = await Download.findAll({ where: status ? { status: { [Op.in]: status } } : {}, order: [['createdAt', 'DESC']], limit: 300 })
      res.json({ downloads: (await visibleDownloads(await requestAccess(req), rows)).map(downloadJson) })
    })
  )
  r.post(
    '/acquisition/downloads/:id/import',
    ...member,
    wrap(async (req, res) => {
      const d = await downloadRow(req)
      if (!d) return void res.status(404).json({ error: 'Download not found' })
      if (!['completed', 'failed'].includes(d.get('status') as string) || !d.get('outputPath')) throw new Error('Only a finished download can be imported again')
      d.set({ status: 'completed', error: null })
      await d.save()
      const job = await queue().enqueue(IMPORT_JOB, { downloadId: d.get('id') })
      res.status(202).json({ jobId: job.get('id') })
    })
  )
  r.delete(
    '/acquisition/downloads/:id',
    ...member,
    wrap(async (req, res) => {
      const d = await downloadRow(req)
      if (!d) return void res.status(404).json({ error: 'Download not found' })
      const blocklist = req.query.blocklist === '1'
      const client = await ClientConnection.findByPk(d.get('clientId') as string)
      if (client && d.get('ref') && ['sent', 'downloading', 'completed'].includes(d.get('status') as string)) {
        try {
          await host().invoke(client.get('pluginId') as string, 'download-client', 'remove', [await liveSettings(client), d.get('ref'), req.query.deleteData === '1'])
        } catch {
          // Gone from the client already.
        }
      }
      const wantedId = ['imported', 'failed', 'removed'].includes(d.get('status') as string) ? null : await failDownload(d, 'Removed by hand', { blocklist, backoff: false })
      d.set('status', 'removed')
      await d.save()
      if (wantedId && blocklist && services.queue) await services.queue.enqueue(SEARCH_JOB, { wantedId, manual: true })
      res.status(204).end()
    })
  )

  // Release calendar.
  r.get(
    '/acquisition/calendar',
    ...read,
    wrap(async (req, res) => {
      const from = isDate(req.query.from) ? req.query.from : today()
      const to = isDate(req.query.to) ? req.query.to : `${Number(from.slice(0, 4)) + 1}${from.slice(4)}`
      res.json({ entries: await calendarEntries(await requestAccess(req), from, to) })
    })
  )
  r.post(
    '/acquisition/calendar/link',
    ...read,
    wrap(async (req, res) => {
      const token = await calendarToken(uid(req), req.body?.renew === true)
      res.json({ url: `${publicUrl(req)}/api/v2/acquisition/calendar.ics?token=${token}` })
    })
  )
  r.get(
    '/acquisition/calendar.ics',
    wrap(async (req, res) => {
      const userId = await userForCalendarToken(String(req.query.token ?? ''))
      const user = userId ? await User.findByPk(userId) : null
      if (!user || user.get('disabled')) return void res.status(404).json({ error: 'Unknown calendar' })
      const from = new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10)
      const to = new Date(Date.now() + 2 * 365 * 86_400_000).toISOString().slice(0, 10)
      res.type('text/calendar; charset=utf-8').send(toIcs(await calendarEntries(await accessFor(user), from, to), APP_NAME))
    })
  )

  // Requests: anyone signed in but guests can ask; admins decide.
  r.get(
    '/requests',
    ...read,
    wrap(async (req, res) => {
      const all = req.query.all === '1' && req.user!.get('role') === 'admin'
      const where: Record<string, unknown> = all ? {} : { userId: uid(req) }
      if (typeof req.query.status === 'string') where.status = { [Op.in]: req.query.status.split(',') }
      const rows = await BookRequest.findAll({ where, order: [['createdAt', 'DESC']], limit: 500 })
      res.json({ requests: await Promise.all(rows.map(requestJson)), quota: await quotaUsage(uid(req)) })
    })
  )
  r.get(
    '/requests/lookup',
    ...read,
    wrap(async (req, res) => {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : ''
      if (!q) return void res.json({ candidates: [] })
      const isbn = /^[0-9Xx-]{10,17}$/.test(q) ? q.replace(/-/g, '') : undefined
      const kind = req.query.format === 'audiobook' ? 'audiobook' : req.query.format === 'comic' ? 'comic' : 'book'
      const result = services.plugins ? await matchBook(services.plugins, isbn ? { isbn, kind } : { title: q, kind }, providerOrder()) : { candidates: [] }
      res.json({ candidates: result.candidates.slice(0, 12) })
    })
  )
  r.post(
    '/requests',
    ...read,
    wrap(async (req, res) => {
      const { request, searchWantedId } = await createRequest(sequelize(), services.plugins, req.user!, req.body ?? {})
      if (searchWantedId && services.queue) await services.queue.enqueue(SEARCH_JOB, { wantedId: searchWantedId })
      res.status(201).json(await requestJson(request))
    })
  )
  r.post(
    '/requests/:id/approve',
    ...admin,
    wrap(async (req, res) => {
      const { request, searchWantedId } = await approveRequest(sequelize(), services.plugins, String(req.params.id), uid(req), req.body ?? {})
      if (searchWantedId && services.queue) await services.queue.enqueue(SEARCH_JOB, { wantedId: searchWantedId })
      res.json(await requestJson(request))
    })
  )
  // For a book whose names don't match what was asked for.
  r.post('/requests/:id/link', ...admin, wrap(async (req, res) => res.json(await requestJson(await linkRequest(services.plugins, String(req.params.id), String(req.body?.workId ?? ''), uid(req))))))
  r.post('/requests/:id/decline', ...admin, wrap(async (req, res) => res.json(await requestJson(await declineRequest(services.plugins, String(req.params.id), uid(req), req.body?.reply)))))
  r.delete(
    '/requests/:id',
    ...read,
    wrap(async (req, res) => {
      const row = await BookRequest.findByPk(String(req.params.id))
      if (!row) return void res.status(404).json({ error: 'Request not found' })
      if (row.get('userId') !== uid(req) && req.user!.get('role') !== 'admin') return void res.status(403).json({ error: 'Not your request' })
      if (row.get('status') !== 'pending') throw new Error('Only a request still waiting for an answer can be withdrawn')
      await row.destroy()
      res.status(204).end()
    })
  )

  return r
}
