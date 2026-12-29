import QRCode from 'qrcode'
import { authorProfile } from '../library/author-profile.js'
import { existsSync } from 'node:fs'
import { seriesFamily, setParent } from '../library/series-parent.js'
import { seriesProgress } from '../library/series-progress.js'
import { letterStarts } from '../library/letters.js'
import express, { type Router } from 'express'
import { Op, type WhereOptions } from 'sequelize'
import { canSeeFile, canSeeHolding, canSeeWork, filterVisibleWorkIds, holdingAllowed, requestAccess, visibleWorkSql, type Access } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { sessionUserJson } from './auth.js'
import { needsConversion, readableCbz } from '../comics/archive.js'
import { targetsFor } from '../convert/index.js'
import { isDocument, readableEpub } from '../documents/cache.js'
import { cleanRules, forgiving, workOrder, workWhere, type WorkRules } from '../library/work-filters.js'
import { similarFor } from '../library/similar.js'
import { statesFor } from '../journal/service.js'
import { latestEvents, recordProgress } from '../library/progress.js'
import { sizedCover, workCover } from '../library/covers.js'
import { adminOnly, publicUrl, wrap } from './util.js'
import {
  Contributor,
  Edition,
  EditionContributor,
  File,
  Holding,
  Library,
  Series,
  Work,
  WorkContributor,
  WorkSeries
} from '../model/index.js'
import { UUID } from '../ids.js'
import { mimeOf } from '../library/media-types.js'



const ext = (p: string) => p.split('.').pop()?.toLowerCase() ?? ''

const workInclude = [
  { model: WorkContributor, as: 'credits', include: [{ model: Contributor, as: 'contributor' }] },
  { model: WorkSeries, as: 'seriesLinks', include: [{ model: Series, as: 'series' }] },
  {
    model: Edition,
    as: 'editions',
    include: [
      { model: EditionContributor, as: 'credits', include: [{ model: Contributor, as: 'contributor' }] },
      { model: Holding, as: 'holdings', include: [{ model: File, as: 'files' }] }
    ]
  }
]

// Library pages don't show files, so they skip loading them (an audiobook can have hundreds).
const listInclude = [
  workInclude[0],
  workInclude[1],
  {
    model: Edition,
    as: 'editions',
    include: [
      { model: EditionContributor, as: 'credits', include: [{ model: Contributor, as: 'contributor' }] },
      { model: Holding, as: 'holdings' }
    ]
  }
]

function credits(list: (WorkContributor | EditionContributor)[] | undefined) {
  return (list ?? [])
    .slice()
    .sort((a, b) => (a.get('position') as number) - (b.get('position') as number))
    .map((c) => ({ id: (c.get('contributor') as Contributor).get('id'), name: (c.get('contributor') as Contributor).get('name'), role: c.get('role') }))
}

function fileJson(f: File) {
  const p = f.get('path') as string
  return {
    id: f.get('id'),
    name: p.split(/[\\/]/).pop(),
    format: ext(p),
    mime: (f.get('mime') as string) ?? mimeOf(p) ?? 'application/octet-stream',
    size: Number(f.get('size') ?? 0) || null,
    trackIndex: f.get('trackIndex'),
    durationSec: f.get('durationSec'),
    chapters: f.get('chapters'),
    url: `/api/v2/files/${f.get('id')}`,
    // CBR, CB7 and CBT open in the readers as a CBZ the server repacks on first read.
    // Text, web pages and office documents open as an EPUB made from them.
    readUrl: needsConversion(p) ? `/api/v2/files/${f.get('id')}/cbz` : isDocument(p) ? `/api/v2/files/${f.get('id')}/epub` : undefined,
    convertsTo: targetsFor(p)
  }
}

type ProgressMap = Record<string, unknown>

/**
 * When a saved position was reached. Apps send positions saved while offline later, with the time
 * they were reached, so an old position doesn't land as the newest and today's stats don't count
 * yesterday's reading. Times in the future or more than 90 days back are taken as now.
 */
export function reachedAt(raw: unknown, now = new Date()): Date {
  if (typeof raw !== 'string') return now
  const at = new Date(raw)
  const t = at.getTime()
  if (Number.isNaN(t) || t > now.getTime() + 60_000 || t < now.getTime() - 90 * 86_400_000) return now
  return at
}

async function progressFor(userId: string, holdingIds: string[]): Promise<ProgressMap> {
  if (!holdingIds.length) return {}
  const events = await latestEvents(userId, { holdingIds })
  const latest: ProgressMap = {}
  for (const e of events) {
    const h = e.get('holdingId') as string
    if (latest[h]) continue
    latest[h] = {
      fraction: e.get('fraction'),
      positionSec: e.get('positionSec'),
      locator: e.get('locator'),
      finished: e.get('finished'),
      device: e.get('device'),
      at: e.get('at')
    }
  }
  return latest
}

/** A work as the web and mobile apps show it: one card, with a chip per format the user has. */
const holdingIdsOf = (work: Work) => ((work.get('editions') as Edition[]) ?? []).flatMap((e) => ((e.get('holdings') as Holding[]) ?? []).map((h) => h.get('id') as string))

/** Several works for a list, with the reader's progress fetched in one query rather than one per work. */
export async function worksJson(works: Work[], userId: string, access?: Access) {
  const [progress, states] = await Promise.all([progressFor(userId, works.flatMap(holdingIdsOf)), statesFor(userId, works.map((w) => w.get('id') as string))])
  return Promise.all(works.map(async (w) => ({ ...(await workJson(w, userId, false, progress, access)), mine: mineJson(states.get(w.get('id') as string)) })))
}

/** What list cards show of the person's own journal: their status, stars and favourite. */
const mineJson = (s: { status: string | null; rating: number | null; favourite: boolean } | undefined) => ({
  status: s?.status ?? null,
  rating: s?.rating ?? null,
  favourite: s?.favourite ?? false
})

/** Loads works by id with what a list card needs, keeping the given order. */
export async function loadForList(ids: string[]) {
  if (!ids.length) return []
  const rows = await Work.findAll({ where: { id: { [Op.in]: ids } }, include: listInclude })
  const byId = new Map(rows.map((w) => [w.get('id') as string, w]))
  return ids.map((id) => byId.get(id)).filter((w): w is Work => !!w)
}

export async function workJson(work: Work, userId?: string, full = false, preloaded?: ProgressMap, access?: Access) {
  const editions = ((work.get('editions') as Edition[]) ?? []).map((e) => {
    // Copies in libraries this person can't use are left out.
    const allowed = ((e.get('holdings') as Holding[]) ?? []).filter((h) => !access || holdingAllowed(access, h.get('libraryId') as string | null))
    const holdings = allowed.map((h) => ({
      id: h.get('id') as string,
      kind: h.get('kind'),
      libraryId: h.get('libraryId'),
      store: h.get('store'),
      room: h.get('room'),
      shelf: h.get('shelf'),
      files: full
        ? ((h.get('files') as File[]) ?? [])
            .slice()
            .sort((a, b) => ((a.get('trackIndex') as number) ?? 0) - ((b.get('trackIndex') as number) ?? 0))
            .map(fileJson)
        : undefined
    }))
    return {
      id: e.get('id'),
      format: e.get('format'),
      language: e.get('language'),
      publisher: e.get('publisher'),
      releaseDate: e.get('releaseDate'),
      isbn: e.get('isbn'),
      durationSec: e.get('durationSec'),
      contributors: credits(e.get('credits') as EditionContributor[]),
      holdings
    }
  })
  const holdingIds = editions.flatMap((e) => e.holdings.map((h) => h.id))
  const formats = [...new Set(editions.filter((e) => e.holdings.length).map((e) => e.format as string))]
  // Store and physical holdings get their own chips, since that's where the copy lives.
  for (const e of editions) for (const h of e.holdings) if (h.kind === 'store' && !formats.includes('store')) formats.push('store')
  return {
    id: work.get('id'),
    title: work.get('title'),
    subtitle: work.get('subtitle'),
    sortTitle: work.get('sortTitle'),
    description: full ? work.get('description') : undefined,
    language: work.get('language'),
    contributors: credits(work.get('credits') as WorkContributor[]),
    series: ((work.get('seriesLinks') as WorkSeries[]) ?? []).map((l) => ({
      id: (l.get('series') as Series).get('id'),
      name: (l.get('series') as Series).get('name'),
      position: l.get('position')
    })),
    formats,
    editions: full ? editions : undefined,
    progress: preloaded ? Object.fromEntries(holdingIds.filter((h) => preloaded[h]).map((h) => [h, preloaded[h]])) : userId ? await progressFor(userId, holdingIds) : undefined,
    ageRating: work.get('ageRating') ?? null,
    ...(full ? { ddc: work.get('ddc') ?? null, lcc: work.get('lcc') ?? null } : {}),
    // Always given: the address answers 404 when no cover is found, and the apps then draw one.
    // The version changes when the work does, so a new cover isn't hidden by the browser's cache.
    coverUrl: `/api/v2/works/${work.get('id')}/cover?v=${new Date((work.get('updatedAt') as Date | undefined) ?? 0).getTime().toString(36)}`,
    addedAt: work.get('createdAt')
  }
}

/** Works with recent, unfinished progress, newest first. */
export async function continueWorkIds(userId: string, access: Access, limit = 20) {
  const events = await latestEvents(userId, { limit: 300 })
  const seen = new Set<string>()
  const holdingIds: string[] = []
  for (const e of events) {
    const h = e.get('holdingId') as string
    if (seen.has(h)) continue
    seen.add(h)
    if (!e.get('finished')) holdingIds.push(h)
  }
  const holdings = holdingIds.length ? await Holding.findAll({ where: { id: { [Op.in]: holdingIds.slice(0, 50) } }, include: [{ model: Edition, as: 'edition' }] }) : []
  const order = new Map(holdingIds.map((h, i) => [h, i]))
  const workIds = [...new Set(holdings.sort((a, b) => order.get(a.get('id') as string)! - order.get(b.get('id') as string)!).map((h) => (h.get('edition') as Edition).get('workId') as string))].slice(0, limit)
  return filterVisibleWorkIds(access, workIds)
}

export function libraryRouter(): Router {
  const r = express.Router()
  r.use(express.json({ limit: '1mb' }))

  const authed = express.Router()
  authed.use(requireUser)

  authed.get(
    '/me',
    wrap(async (req, res) => {
      res.json(await sessionUserJson(req.user!))
    })
  )

  authed.get(
    '/libraries',
    wrap(async (req, res) => {
      const a = await requestAccess(req)
      const libs = (await Library.findAll({ order: [['createdAt', 'ASC']] })).filter((l) => a.libraryIds === null || a.libraryIds.includes(l.get('id') as string))
      res.json({ libraries: libs.map((l) => ({ id: l.get('id'), name: l.get('name'), type: l.get('type') })) })
    })
  )

  authed.get(
    '/works',
    wrap(async (req, res) => {
      const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 60) || 60))
      const offset = Math.max(0, Number(req.query.offset ?? 0) || 0)
      let rules: WorkRules
      try {
        rules = cleanRules(req.query)
      } catch (err) {
        return void res.status(400).json({ error: (err as Error).message })
      }
      const access = await requestAccess(req)
      const mine = req.user!.get('id') as string
      const pageOf = (where: WhereOptions) => Work.findAll({ attributes: ['id'], where, order: workOrder(rules.sort, mine), offset, limit })
      const [found, asked] = await Promise.all([forgiving(rules, mine, access), pageOf(workWhere(rules, mine, access))])
      const { total, corrected } = found
      const page = corrected ? await pageOf(found.where) : asked
      const works = await loadForList(page.map((w) => w.get('id') as string))
      res.json({ total, works: await worksJson(works, req.user!.get('id') as string, access), ...(corrected ? { corrected } : {}) })
    })
  )

  authed.get(
    '/works/:id',
    wrap(async (req, res) => {
      const id = String(req.params.id)
      const access = await requestAccess(req)
      const work = UUID.test(id) && (await canSeeWork(access, id)) ? await Work.findByPk(id, { include: workInclude }) : null
      if (!work) return void res.status(404).json({ error: 'Not found' })
      const userId = req.user!.get('id') as string
      const states = await statesFor(userId, [id])
      res.json({ ...(await workJson(work, userId, true, undefined, access)), mine: mineJson(states.get(id)) })
    })
  )

  // A code to scan that opens the book in the app, for a card or a gift.
  authed.get(
    '/works/:id/qr',
    wrap(async (req, res) => {
      const id = String(req.params.id)
      if (!UUID.test(id) || !(await canSeeWork(await requestAccess(req), id))) return void res.status(404).json({ error: 'Not found' })
      res.type('image/svg+xml').send(await QRCode.toString(`${publicUrl(req).replace(/\/+$/, '')}/#/work/${id}`, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 }))
    })
  )

  // Books like this one, with what they share.
  authed.get(
    '/works/:id/similar',
    wrap(async (req, res) => {
      const id = String(req.params.id)
      const access = await requestAccess(req)
      if (!UUID.test(id) || !(await canSeeWork(access, id))) return void res.status(404).json({ error: 'Not found' })
      const similar = await similarFor(access, id)
      const works = new Map((await worksJson(await loadForList(similar.map((x) => x.workId)), req.user!.get('id') as string, access)).map((w) => [w.id as string, w]))
      res.json({ works: similar.filter((x) => works.has(x.workId)).map((x) => ({ ...works.get(x.workId)!, shares: { author: x.author, tags: x.tags } })) })
    })
  )

  authed.get(
    '/works/:id/cover',
    wrap(async (req, res) => {
      const id = String(req.params.id)
      if (!UUID.test(id) || !(await canSeeWork(await requestAccess(req), id))) return void res.status(404).json({ error: 'Not found' })
      const found = await workCover(id)
      if (!found) return void res.status(404).set('Cache-Control', 'private, max-age=600').json({ error: 'No cover' })
      const cover = await sizedCover(found, Number(req.query.w) || 0)
      res.type(cover.type)
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.sendFile(cover.path, { dotfiles: 'allow', headers: { 'Cache-Control': 'private, max-age=86400' } })
    })
  )

  authed.get(
    '/files/:id',
    wrap(async (req, res) => {
      const id = String(req.params.id)
      const access = await requestAccess(req)
      const file = UUID.test(id) && (await canSeeFile(access, id)) ? await File.findByPk(id) : null
      if (!file) return void res.status(404).json({ error: 'Not found' })
      const p = file.get('path') as string
      // ?download=1 saves the file rather than streaming it, which needs download permission.
      if (req.query.download !== undefined) {
        if (!access.canDownload) return void res.status(403).json({ error: 'Downloads are turned off for this account' })
        res.attachment(p.split(/[\\/]/).pop())
      }
      const type = (file.get('mime') as string) ?? mimeOf(p)
      if (type) res.type(type)
      // A web page or drawing kept in a library folder could carry script. Opened straight from
      // this address it would run as the app itself, so it is locked down and never run.
      if (/html|svg|xml|javascript/i.test(String(res.getHeader('Content-Type') ?? ''))) res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:")
      // Only paths stored in the library are served; range requests are handled by sendFile.
      res.sendFile(p, { dotfiles: 'allow', headers: { 'Cache-Control': 'private, max-age=3600' } })
    })
  )

  authed.get(
    '/files/:id/epub',
    wrap(async (req, res) => {
      const id = String(req.params.id)
      const file = UUID.test(id) && (await canSeeFile(await requestAccess(req), id)) ? await File.findByPk(id) : null
      if (!file) return void res.status(404).json({ error: 'Not found' })
      const p = file.get('path') as string
      if (!isDocument(p)) return void res.status(400).json({ error: 'Only text, web page and office documents are turned into an EPUB' })
      if (!existsSync(p)) return void res.status(404).json({ error: 'The file is missing from the library folder' })
      let epub: string
      try {
        epub = await readableEpub(p)
      } catch (e) {
        return void res.status(422).json({ error: (e as Error).message })
      }
      res.type('application/epub+zip')
      res.sendFile(epub, { dotfiles: 'allow', headers: { 'Cache-Control': 'private, max-age=3600' } })
    })
  )

  authed.get(
    '/files/:id/cbz',
    wrap(async (req, res) => {
      const id = String(req.params.id)
      const file = UUID.test(id) && (await canSeeFile(await requestAccess(req), id)) ? await File.findByPk(id) : null
      if (!file) return void res.status(404).json({ error: 'Not found' })
      const p = file.get('path') as string
      if (!needsConversion(p)) return void res.status(400).json({ error: 'Only CBR, CB7 and CBT files are converted' })
      if (!existsSync(p)) return void res.status(404).json({ error: 'The file is missing from the library folder' })
      let cbz: string
      try {
        cbz = await readableCbz(p)
      } catch (e) {
        return void res.status(422).json({ error: (e as Error).message })
      }
      res.type('application/vnd.comicbook+zip')
      // The path is one the server made in its cache folder, which may sit under a dot folder.
      res.sendFile(cbz, { dotfiles: 'allow', headers: { 'Cache-Control': 'private, max-age=3600' } })
    })
  )

  authed.post(
    '/progress',
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { holdingId?: string; fraction?: number; positionSec?: number; locator?: string; finished?: boolean; device?: string; incognito?: boolean; at?: string }
      // Reading incognito: nothing is saved, so the book's place, history and stats stay as they were.
      if (b.incognito === true || req.get('x-incognito') === '1') return void res.status(202).json({ saved: false })
      if (!b.holdingId || !UUID.test(b.holdingId) || !(await canSeeHolding(await requestAccess(req), b.holdingId))) return void res.status(400).json({ error: 'Unknown holding' })
      if (typeof b.fraction !== 'number' || !Number.isFinite(b.fraction)) return void res.status(400).json({ error: 'fraction must be a number' })
      const e = await recordProgress({
        userId: req.user!.get('id') as string,
        holdingId: b.holdingId,
        fraction: b.fraction,
        positionSec: typeof b.positionSec === 'number' ? b.positionSec : undefined,
        locator: typeof b.locator === 'string' ? b.locator.slice(0, 2000) : undefined,
        finished: !!b.finished,
        device: typeof b.device === 'string' ? b.device.slice(0, 120) : 'web',
        at: reachedAt(b.at)
      })
      res.status(201).json({ at: e.get('at'), fraction: e.get('fraction') })
    })
  )

  authed.get(
    '/continue',
    wrap(async (req, res) => {
      const access = await requestAccess(req)
      const workIds = await continueWorkIds(req.user!.get('id') as string, access)
      res.json({ works: await worksJson(await loadForList(workIds), req.user!.get('id') as string, access) })
    })
  )

  // Series and authors: lists with a book count, and a page of each one's books.
  const people = (kind: 'series' | 'authors') =>
    wrap(async (req, res) => {
      const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 100) || 100))
      const offset = Math.max(0, Number(req.query.offset ?? 0) || 0)
      const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase().replace(/[%_\\]/g, '') : ''
      const sequelize = Work.sequelize!
      const c = (n: string) => sequelize.getQueryInterface().quoteIdentifier(n)
      const model = kind === 'series' ? Series : Contributor
      const alias = kind === 'series' ? 'Series' : 'Contributor'
      // Only books this person may see count.
      const visible = visibleWorkSql(await requestAccess(req), `l.${c('workId')}`, `(SELECT w.${c('ageRating')} FROM ${c('works')} w WHERE w.${c('id')} = l.${c('workId')})`)
      // A series made of others counts their books too, and may have none of its own.
      const inside = kind === 'series' ? ((await Series.findAll({ attributes: ['id', 'parentId'], where: { parentId: { [Op.ne]: null } } })) as Series[]) : []
      const within = inside.length ? ` OR l.${c('seriesId')} IN (SELECT k.${c('id')} FROM ${c('series')} k WHERE k.${c('parentId')} = ${c(alias)}.${c('id')})` : ''
      const link =
        (kind === 'series'
          ? `FROM ${c('work_series')} l WHERE (l.${c('seriesId')} = ${c(alias)}.${c('id')}${within})`
          : `FROM ${c('work_contributors')} l WHERE l.${c('contributorId')} = ${c(alias)}.${c('id')} AND l.${c('role')} IN ('author', 'writer')`) + (visible ? ` AND ${visible}` : '')
      const where = {
        [Op.and]: [
          sequelize.literal(`EXISTS (SELECT 1 ${link})`),
          ...(q ? [sequelize.where(sequelize.fn('LOWER', sequelize.col(`${alias}.name`)), { [Op.like]: `%${q}%` })] : [])
        ]
      }
      const total = await (model as typeof Series).count({ where })
      const rows = await (model as typeof Series).findAll({
        attributes: ['id', 'name', [sequelize.literal(`(SELECT COUNT(DISTINCT l.${c('workId')}) ${link})`), 'books']],
        where,
        order: [['name', 'ASC'], ['id', 'ASC']],
        offset,
        limit
      })
      // A few of each one's books, for the covers shown with it: a series in reading order.
      const ids = rows.map((row) => row.get('id') as string)
      const links = !ids.length
        ? []
        : kind === 'series'
          ? (await WorkSeries.findAll({ attributes: ['seriesId', 'workId', 'position'], where: { seriesId: { [Op.in]: [...ids, ...inside.filter((s) => ids.includes(s.get('parentId') as string)).map((s) => s.get('id') as string)] } } })).flatMap((l) => [l.get('seriesId') as string, inside.find((s) => s.get('id') === l.get('seriesId'))?.get('parentId') as string | undefined].filter((o): o is string => !!o).map((owner) => ({ owner, workId: l.get('workId') as string, position: l.get('position') as string | null })))
          : (await WorkContributor.findAll({ attributes: ['contributorId', 'workId'], where: { contributorId: { [Op.in]: ids }, role: { [Op.in]: ['author', 'writer'] } } })).map((l) => ({ owner: l.get('contributorId') as string, workId: l.get('workId') as string, position: null }))
      const access = await requestAccess(req)
      const seen = new Set(await filterVisibleWorkIds(access, [...new Set(links.map((l) => l.workId))]))
      const byOwner = new Map<string, typeof links>()
      for (const l of links) if (seen.has(l.workId)) (byOwner.get(l.owner) ?? byOwner.set(l.owner, []).get(l.owner)!).push(l)
      const num = (p: string | null) => (p && Number.isFinite(parseFloat(p)) ? parseFloat(p) : Infinity)
      const coversOf = (id: string) =>
        [...new Set((byOwner.get(id) ?? []).sort((a, b) => num(a.position) - num(b.position) || a.workId.localeCompare(b.workId)).map((l) => l.workId))].slice(0, 3)
      // For the letter strip: every name, in the same order, to say where each letter starts.
      const letters = req.query.letters
        ? letterStarts(((await (model as typeof Series).findAll({ attributes: ['id', 'name'], where, order: [['name', 'ASC'], ['id', 'ASC']], limit: 100_000, raw: true })) as unknown as { name: string }[]).map((row) => row.name))
        : undefined
      res.json({ total, ...(letters ? { letters } : {}), [kind]: rows.map((row) => ({ id: row.get('id'), name: row.get('name'), books: Number(row.get('books')), covers: coversOf(row.get('id') as string) })) })
    })
  const personWorks = (kind: 'series' | 'authors') =>
    wrap(async (req, res) => {
      const id = String(req.params.id)
      const row = UUID.test(id) ? await (kind === 'series' ? Series.findByPk(id) : Contributor.findByPk(id)) : null
      if (!row) return void res.status(404).json({ error: 'Not found' })
      const links =
        kind === 'series'
          ? (await WorkSeries.findAll({ where: { seriesId: id } })).map((l) => ({ workId: l.get('workId') as string, position: l.get('position') as string | null }))
          : (await WorkContributor.findAll({ where: { contributorId: id, role: { [Op.in]: ['author', 'writer'] } } })).map((l) => ({ workId: l.get('workId') as string, position: null }))
      const access = await requestAccess(req)
      const works = await loadForList(await filterVisibleWorkIds(access, [...new Set(links.map((l) => l.workId))].slice(0, 500)))
      const pos = new Map(links.map((l) => [l.workId, parseFloat(l.position ?? '')]))
      // Series in reading order; an author's books by title. Book 0 (a prequel) comes first,
      // and books with no number last.
      const place = (n: number | undefined) => (n === undefined || Number.isNaN(n) ? Number.MAX_SAFE_INTEGER : n)
      works.sort((a, b) =>
        kind === 'series'
          ? place(pos.get(a.get('id') as string)) - place(pos.get(b.get('id') as string))
          : String(a.get('sortTitle') ?? '').localeCompare(String(b.get('sortTitle') ?? ''))
      )
      const userId = req.user!.get('id') as string
      const progress = kind === 'series' ? await seriesProgress(id, links, works, userId, access) : undefined
      res.json({ id: row.get('id'), name: row.get('name'), works: await worksJson(works, userId, access), ...(progress ? { progress } : {}), ...(kind === 'series' ? await seriesFamily(row as Series, access) : {}), ...(kind === 'authors' ? { profile: await authorProfile(id) } : {}) })
    })
  authed.get('/series', people('series'))
  authed.get('/series/:id', personWorks('series'))
  authed.put(
    '/series/:id/parent',
    express.json(),
    adminOnly,
    wrap(async (req, res) => {
      const row = UUID.test(String(req.params.id)) ? await Series.findByPk(String(req.params.id)) : null
      if (!row) return void res.status(404).json({ error: 'Not found' })
      await setParent(row, req.body?.name, req.body?.place)
      res.json(await seriesFamily(row, await requestAccess(req)))
    })
  )
  authed.get('/authors', people('authors'))
  authed.get('/authors/:id', personWorks('authors'))

  r.use(authed)
  return r
}
