import { createHash } from 'node:crypto'
import type { MetadataKind, PluginManifest, TrackerEntry, TrackerHighlight, TrackerMatch, TrackerPage, TrackerQuery, TrackerState, TrackerUpdate } from '@biblionox/sdk'
import { Op } from 'sequelize'
import { latestEvents } from '../library/progress.js'
import { kindOf, loadWork, queryFor } from '../library/work-query.js'
import {
  Annotation,
  Contributor,
  Edition,
  Holding,
  ProgressEvent,
  Read,
  Series,
  TrackerAccount,
  TrackerExport,
  TrackerLink,
  Work,
  WorkContributor,
  WorkSeries,
  WorkUserState,
  type TrackerOptions
} from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { callTracker, featuresOf, optionsFor, trackerManifest } from './accounts.js'
import { queuePending } from './history.js'
import { journalReads, journalState, setJournalState, toDate, upsertJournalRead } from './journal.js'
import { norm } from '../plugins/builtin/meta-util.js'
import { inTurn } from '../jobs/turns.js'

/** A search result at least this sure links a book without asking. */
export const LINK_THRESHOLD = 0.85

export interface SyncResult {
  pushed: number
  linked: number
  unmatched: number
  pulled: number
  applied: number
  pending: number
  highlights: number
  errors: { title: string; error: string }[]
}

type Subject = { type: 'work' | 'series'; id: string }

const isComic = (k: MetadataKind) => k === 'comic' || k === 'manga'

/* ------------------------------------------------------------------ local state */

/** The person's state for one book, as a tracker sees it. Private books give null. */
export async function workState(userId: string, workId: string, options: Required<TrackerOptions>): Promise<TrackerState | null> {
  const row = await journalState(userId, workId)
  if (row?.get('private')) return null
  const work = await loadWork(workId)
  const editions = (work.get('editions') as Edition[]) ?? []
  const holdingIds = editions.flatMap((e) => ((e.get('holdings') as Holding[]) ?? []).map((h) => h.get('id') as string))
  const latest = holdingIds.length ? await ProgressEvent.findOne({ where: { userId, holdingId: { [Op.in]: holdingIds } }, order: [['at', 'DESC']] }) : null
  const reads = await Read.findAll({ where: { userId, workId }, order: [['createdAt', 'ASC']] })
  const lastRead = reads[reads.length - 1]
  const fraction = (latest?.get('fraction') as number | undefined) ?? 0
  const finished = !!latest?.get('finished')
  const state: TrackerState = {}
  const status = (row?.get('status') as TrackerState['status'] | null) ?? (finished ? 'finished' : fraction > 0 ? 'reading' : undefined)
  if (status) state.status = status
  if (fraction > 0 || finished) state.progress = finished ? 1 : Math.round(fraction * 1000) / 1000
  if (latest) {
    const edition = editions.find((e) => ((e.get('holdings') as Holding[]) ?? []).some((h) => h.get('id') === latest.get('holdingId')))
    if (edition?.get('format') === 'audiobook') {
      const total = (edition.get('durationSec') as number | null) ?? null
      const pos = (latest.get('positionSec') as number | null) ?? (total ? fraction * total : null)
      if (pos !== null) state.seconds = Math.round(finished && total ? total : pos)
    } else {
      const pages = editions.map((e) => e.get('pageCount') as number | null).find((p) => !!p)
      if (pages) state.pages = Math.round((finished ? 1 : fraction) * pages)
    }
  }
  if (options.ratings && row?.get('rating')) state.rating = row.get('rating') as number
  const started = lastRead?.get('startedAt') as Date | null | undefined
  const done = lastRead?.get('finishedAt') as Date | null | undefined
  if (started) state.startedAt = started.toISOString()
  if (done && lastRead?.get('outcome') === 'finished') state.finishedAt = done.toISOString()
  return Object.keys(state).length ? state : null
}

const chapterNumber = (position: unknown) => {
  const n = Number(String(position ?? '').replace(/[^\d.]/g, ''))
  return Number.isFinite(n) && n > 0 ? n : null
}

/** For manga and comics, tracked per series: the highest chapter the person finished. */
export async function seriesState(userId: string, seriesId: string): Promise<TrackerState | null> {
  const links = await WorkSeries.findAll({ where: { seriesId } })
  let chapters = 0
  let started: Date | null = null
  let any = false
  for (const l of links) {
    const workId = l.get('workId') as string
    const st = await journalState(userId, workId)
    if (st?.get('private')) continue
    const holdings = await Holding.findAll({ attributes: ['id'], include: [{ model: Edition, as: 'edition', attributes: [], where: { workId } }] })
    if (!holdings.length) continue
    const latest = await ProgressEvent.findOne({ where: { userId, holdingId: { [Op.in]: holdings.map((h) => h.get('id') as string) } }, order: [['at', 'DESC']] })
    const read = await Read.findOne({ where: { userId, workId, outcome: 'finished' } })
    if (!latest && !read && !st?.get('status')) continue
    any = true
    const first = await ProgressEvent.findOne({ where: { userId, holdingId: { [Op.in]: holdings.map((h) => h.get('id') as string) } }, order: [['at', 'ASC']] })
    const at = (first?.get('at') as Date | undefined) ?? null
    if (at && (!started || at < started)) started = at
    const done = !!read || !!latest?.get('finished') || ((latest?.get('fraction') as number | undefined) ?? 0) >= 0.98 || st?.get('status') === 'finished'
    const n = chapterNumber(l.get('position'))
    if (done && n !== null && n > chapters) chapters = Math.floor(n)
  }
  if (!any) return null
  const state: TrackerState = { status: 'reading', chapters }
  if (started) state.startedAt = started.toISOString()
  return state
}

/* ------------------------------------------------------------------ what to sync */

/** Books the person has any history with (changed since a time, when given), split by kind. */
async function candidates(userId: string, since: Date | null, kinds: Set<string>): Promise<Subject[]> {
  const changed = since ? { [Op.gt]: since } : undefined
  const workIds = new Set<string>()
  for (const r of await WorkUserState.findAll({ attributes: ['workId'], where: { userId, ...(changed ? { updatedAt: changed } : {}) } })) workIds.add(r.get('workId') as string)
  for (const r of await Read.findAll({ attributes: ['workId'], where: { userId, ...(changed ? { updatedAt: changed } : {}) } })) workIds.add(r.get('workId') as string)
  // One row per copy read, not every saved position.
  const read = (await latestEvents(userId, since ? { since } : {})).map((e) => e.get('holdingId') as string)
  for (let i = 0; i < read.length; i += 500) {
    const holdings = await Holding.findAll({ attributes: ['id'], where: { id: { [Op.in]: read.slice(i, i + 500) } }, include: [{ model: Edition, as: 'edition', attributes: ['workId'] }] })
    for (const h of holdings) {
      const w = (h.get('edition') as Edition | undefined)?.get('workId') as string | undefined
      if (w) workIds.add(w)
    }
  }
  const out: Subject[] = []
  const seenSeries = new Set<string>()
  for (const id of workIds) {
    let work: Work
    try {
      work = await loadWork(id)
    } catch {
      continue
    }
    const kind = kindOf(work)
    if (!kinds.has(kind)) continue
    if (isComic(kind)) {
      const link = ((work.get('seriesLinks') as WorkSeries[]) ?? [])[0]
      const seriesId = link?.get('seriesId') as string | undefined
      if (seriesId && !seenSeries.has(seriesId)) {
        seenSeries.add(seriesId)
        out.push({ type: 'series', id: seriesId })
      }
    } else out.push({ type: 'work', id })
  }
  return out
}

async function queryForSubject(subject: Subject): Promise<{ query: TrackerQuery; title: string } | null> {
  if (subject.type === 'work') {
    const work = await loadWork(subject.id)
    const q = queryFor(work)
    return {
      title: work.get('title') as string,
      query: { title: q.title!, author: q.author, isbn: q.isbn, asin: q.asin, kind: q.kind ?? 'book', externalIds: (work.get('externalIds') as Record<string, string>) ?? {} }
    }
  }
  const series = await Series.findByPk(subject.id)
  if (!series) return null
  const anyWork = await WorkSeries.findOne({ where: { seriesId: subject.id } })
  const kind = anyWork ? kindOf(await loadWork(anyWork.get('workId') as string)) : 'manga'
  const name = series.get('name') as string
  return { title: name, query: { title: name, series: name, kind, externalIds: (series.get('externalIds') as Record<string, string>) ?? {} } }
}

/** Remembers the service's id on the book or series, so a later metadata match and other accounts can use it. */
async function rememberId(subject: Subject, idKey: string | undefined, remoteId: string) {
  if (!idKey) return
  const row = subject.type === 'work' ? await Work.findByPk(subject.id) : await Series.findByPk(subject.id)
  if (!row) return
  const ids = (row.get('externalIds') as Record<string, string>) ?? {}
  if (ids[idKey] === remoteId) return
  row.set('externalIds', { ...ids, [idKey]: remoteId })
  await row.save()
}

/** Finds or makes the link for a book; searches the service when there is none. */
async function linkFor(host: PluginHost, account: TrackerAccount, manifest: PluginManifest, subject: Subject, result: SyncResult): Promise<TrackerLink | null> {
  const accountId = account.get('id') as string
  const existing = await TrackerLink.findOne({ where: { accountId, subjectType: subject.type, subjectId: subject.id } })
  if (existing) return existing.get('status') === 'linked' ? existing : null
  const q = await queryForSubject(subject)
  if (!q) return null
  const idKey = featuresOf(manifest).idKey
  const known = idKey ? q.query.externalIds?.[idKey] : undefined
  let matches: TrackerMatch[] = known ? [{ remoteId: known, title: q.title, confidence: 1 }] : []
  if (!known) matches = await callTracker<TrackerMatch[]>(host, account, 'search', [q.query])
  const best = matches.slice().sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))[0]
  if (best && (best.confidence ?? 0) >= LINK_THRESHOLD) {
    result.linked++
    await rememberId(subject, idKey, best.remoteId)
    return TrackerLink.create({ accountId, subjectType: subject.type, subjectId: subject.id, status: 'linked', remoteId: best.remoteId, url: best.url?.slice(0, 500) ?? null, title: (best.title || q.title).slice(0, 500) })
  }
  result.unmatched++
  await TrackerLink.create({ accountId, subjectType: subject.type, subjectId: subject.id, status: 'unmatched', title: q.title.slice(0, 500), candidates: matches.slice(0, 5) })
  return null
}

/** Only the parts a tracker compares, so an unchanged book isn't sent again. */
const PUSH_KEYS: (keyof TrackerState)[] = ['status', 'progress', 'pages', 'seconds', 'chapters', 'rating', 'startedAt', 'finishedAt']
export function sameState(a: TrackerState | null | undefined, b: TrackerState | null | undefined) {
  if (!a || !b) return false
  return PUSH_KEYS.every((k) => {
    const x = a[k]
    const y = b[k]
    if (k === 'startedAt' || k === 'finishedAt') return (x as string | undefined)?.slice(0, 10) === (y as string | undefined)?.slice(0, 10)
    if (k === 'progress') return Math.abs(((x as number) ?? 0) - ((y as number) ?? 0)) < 0.005
    return x === y
  })
}

async function push(host: PluginHost, account: TrackerAccount, manifest: PluginManifest, options: Required<TrackerOptions>, since: Date | null, result: SyncResult) {
  const userId = account.get('userId') as string
  const kinds = new Set<string>(featuresOf(manifest).kinds)
  const subjects = await candidates(userId, since, kinds)
  // Links someone matched by hand since the last sync are sent too.
  const fresh = await TrackerLink.findAll({ where: { accountId: account.get('id'), status: 'linked', lastSentAt: null } })
  for (const l of fresh) if (!subjects.some((s) => s.id === l.get('subjectId'))) subjects.push({ type: l.get('subjectType') as Subject['type'], id: l.get('subjectId') as string })
  for (const subject of subjects) {
    let title = subject.id
    try {
      const state = subject.type === 'work' ? await workState(userId, subject.id, options) : await seriesState(userId, subject.id)
      if (!state) continue
      const link = await linkFor(host, account, manifest, subject, result)
      if (!link) continue
      title = (link.get('title') as string) ?? title
      const previous = link.get('lastSent') as TrackerState | null
      if (sameState(previous, state)) continue
      // A series knows only "reading" and a chapter count. With no new chapter there is nothing to
      // say, and the service may have it as finished or paused.
      if (subject.type === 'series' && previous?.chapters !== undefined && previous.status !== 'want' && (state.chapters ?? 0) <= previous.chapters) continue
      // Chapters read never go backwards on the service: reading an old chapter again isn't a regression.
      if (previous?.chapters !== undefined && state.chapters !== undefined && state.chapters < previous.chapters) state.chapters = previous.chapters
      const out = await callTracker<TrackerUpdate>(host, account, 'update', [link.get('remoteId'), state, previous ?? undefined])
      link.set({ lastSent: state, lastSentAt: new Date(), ...(out?.url ? { url: out.url.slice(0, 500) } : {}) })
      await link.save()
      result.pushed++
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (account.get('status') === 'sign-in') throw err
      result.errors.push({ title, error: message })
    }
  }
}

/* ------------------------------------------------------------------ pull */

interface Index {
  byIsbn: Map<string, string>
  byAsin: Map<string, string>
  byId: Map<string, string>
  byTitle: Map<string, { id: string; authors: string[] }[]>
}

/** Every book in the library by ISBN, ASIN, the service's id and normalised title. */
async function libraryIndex(idKey?: string): Promise<Index> {
  const index: Index = { byIsbn: new Map(), byAsin: new Map(), byId: new Map(), byTitle: new Map() }
  for (const e of await Edition.findAll({ attributes: ['workId', 'isbn', 'asin'] })) {
    if (e.get('isbn')) index.byIsbn.set(String(e.get('isbn')).replace(/-/g, ''), e.get('workId') as string)
    if (e.get('asin')) index.byAsin.set(String(e.get('asin')).toUpperCase(), e.get('workId') as string)
  }
  const works = await Work.findAll({ attributes: ['id', 'title', 'externalIds'], include: [{ model: WorkContributor, as: 'credits', include: [{ model: Contributor, as: 'contributor', attributes: ['name'] }] }] })
  for (const w of works) {
    const id = w.get('id') as string
    const ids = (w.get('externalIds') as Record<string, string>) ?? {}
    if (idKey && ids[idKey]) index.byId.set(ids[idKey], id)
    if (ids.isbn) index.byIsbn.set(ids.isbn.replace(/-/g, ''), id)
    const key = norm(w.get('title') as string)
    if (!index.byTitle.has(key)) index.byTitle.set(key, [])
    index.byTitle.get(key)!.push({ id, authors: ((w.get('credits') as WorkContributor[]) ?? []).map((c) => norm((c.get('contributor') as Contributor).get('name') as string)) })
  }
  return index
}

/** The library book an entry is about, by id, ISBN, ASIN, then title and author. */
export function findWork(index: Index, e: { remoteId?: string; isbn?: string; asin?: string; title: string; authors?: string[] }): string | null {
  if (e.remoteId && index.byId.has(e.remoteId)) return index.byId.get(e.remoteId)!
  if (e.isbn && index.byIsbn.has(e.isbn.replace(/-/g, ''))) return index.byIsbn.get(e.isbn.replace(/-/g, ''))!
  if (e.asin && index.byAsin.has(e.asin.toUpperCase())) return index.byAsin.get(e.asin.toUpperCase())!
  const same = index.byTitle.get(norm(e.title)) ?? []
  if (!same.length) return null
  const wanted = (e.authors ?? []).map(norm).filter(Boolean)
  if (!wanted.length) return same.length === 1 ? same[0].id : null
  const hit = same.filter((w) => w.authors.some((a) => wanted.some((x) => a === x || a.split(' ').pop() === x.split(' ').pop())))
  return hit.length === 1 ? hit[0].id : null
}

async function pull(host: PluginHost, account: TrackerAccount, manifest: PluginManifest, options: Required<TrackerOptions>, result: SyncResult) {
  const userId = account.get('userId') as string
  const accountId = account.get('id') as string
  const pluginId = account.get('pluginId') as string
  const idKey = featuresOf(manifest).idKey
  const index = await libraryIndex(idKey)
  const seriesByName = new Map<string, string>()
  const seriesById = new Map<string, string>()
  for (const s of await Series.findAll({ attributes: ['id', 'name', 'externalIds'] })) {
    seriesByName.set(norm(s.get('name') as string), s.get('id') as string)
    const ids = (s.get('externalIds') as Record<string, string>) ?? {}
    if (idKey && ids[idKey]) seriesById.set(ids[idKey], s.get('id') as string)
  }
  let cursor: string | undefined
  let pages = 0
  do {
    const page = await callTracker<TrackerPage>(host, account, 'library', cursor ? [cursor] : [])
    for (const entry of page.entries) {
      result.pulled++
      try {
        const comic = entry.kind === 'manga' || entry.kind === 'comic'
        let link = await TrackerLink.findOne({ where: { accountId, remoteId: entry.remoteId } })
        if (!link) {
          const subject: Subject | null = comic
            ? (() => {
                const id = seriesById.get(entry.remoteId) ?? seriesByName.get(norm(entry.title))
                return id ? { type: 'series' as const, id } : null
              })()
            : (() => {
                const id = findWork(index, entry)
                return id ? { type: 'work' as const, id } : null
              })()
          if (!subject) {
            // Not in the library: kept, and applied if the book arrives later.
            if (!comic) {
              await queuePending(userId, pluginId, entry.remoteId, { title: entry.title, author: entry.authors?.[0], isbn: entry.isbn }, entryHistory(entry, options))
              result.pending++
            }
            continue
          }
          const existing = await TrackerLink.findOne({ where: { accountId, subjectType: subject.type, subjectId: subject.id } })
          if (existing) {
            existing.set({ status: 'linked', remoteId: entry.remoteId, url: entry.url?.slice(0, 500) ?? null, candidates: [] })
            await existing.save()
            link = existing
          } else link = await TrackerLink.create({ accountId, subjectType: subject.type, subjectId: subject.id, status: 'linked', remoteId: entry.remoteId, url: entry.url?.slice(0, 500) ?? null, title: entry.title.slice(0, 500) })
          await rememberId(subject, idKey, entry.remoteId)
          result.linked++
        }
        if (link.get('subjectType') !== 'work') {
          // A series' chapter count stays as the service has it; it is only the starting point for pushes.
          // Chapters read elsewhere move that point on, so a push never takes them back.
          const before = link.get('lastSent') as TrackerState | null
          const chapters = Math.max(before?.chapters ?? 0, entry.chapters ?? 0)
          if (!before || before.status !== entry.status || (before.chapters ?? 0) !== chapters) {
            link.set({ lastSent: { ...(before ?? { rating: entry.rating }), status: entry.status, chapters }, lastSentAt: new Date() })
            await link.save()
          }
          continue
        }
        if (await applyEntry(userId, link.get('subjectId') as string, pluginId, entry, options)) result.applied++
        // What the service has now is what was last "sent": no echo of the same change back.
        link.set({ lastSent: entryState(entry), lastSentAt: new Date() })
        await link.save()
      } catch (err) {
        result.errors.push({ title: entry.title, error: err instanceof Error ? err.message : String(err) })
      }
    }
    cursor = page.cursor
    pages++
  } while (cursor && pages < 500)
}

const entryState = (e: TrackerEntry): TrackerState => Object.fromEntries(PUSH_KEYS.filter((k) => e[k] !== undefined).map((k) => [k, e[k]])) as TrackerState

const entryHistory = (e: TrackerEntry, options: Required<TrackerOptions>) => ({
  status: e.status,
  rating: options.ratings ? e.rating : undefined,
  reads: e.startedAt || e.finishedAt ? [{ startedAt: e.startedAt, finishedAt: e.finishedAt, outcome: e.status === 'finished' ? ('finished' as const) : e.status === 'dnf' ? ('dnf' as const) : ('reading' as const) }] : [],
  isbns: e.isbn ? [e.isbn] : [],
  authors: e.authors
})

/**
 * Applies an entry from the service to the person's journal when the service changed it more
 * recently than the journal did. Returns whether anything changed.
 */
export async function applyEntry(userId: string, workId: string, source: string, e: TrackerEntry, options: Required<TrackerOptions>) {
  const row = await journalState(userId, workId)
  if (row?.get('private')) return false
  const localAt = (row?.get('updatedAt') as Date | undefined)?.getTime() ?? 0
  const remoteAt = e.updatedAt ? new Date(e.updatedAt).getTime() : 0
  if (row && remoteAt && remoteAt <= localAt) return false
  let changed = false
  const change: { status?: TrackerState['status']; rating?: number } = {}
  if (e.status && e.status !== row?.get('status')) change.status = e.status
  if (options.ratings && e.rating !== undefined && e.rating !== row?.get('rating')) change.rating = e.rating
  if (Object.keys(change).length) {
    await setJournalState(userId, workId, change)
    changed = true
  }
  if (e.startedAt || (e.finishedAt && e.status === 'finished')) {
    const outcome = e.status === 'finished' ? 'finished' : e.status === 'dnf' ? 'dnf' : 'reading'
    const key = `${e.remoteId}:${(e.startedAt ?? e.finishedAt ?? '').slice(0, 10)}`
    const startedAt = toDate(e.startedAt)
    const finishedAt = outcome === 'reading' ? null : toDate(e.finishedAt)
    // A read-through the journal already has (often the one this server sent) is updated in place,
    // not added a second time.
    const sameDay = startedAt ? (await journalReads(userId, workId)).find((r) => r.get('source') !== source && (r.get('startedAt') as Date | null)?.toISOString().slice(0, 10) === startedAt.toISOString().slice(0, 10)) : undefined
    if (sameDay) {
      if (sameDay.get('outcome') !== outcome || (sameDay.get('finishedAt') as Date | null)?.getTime() !== finishedAt?.getTime()) {
        await sameDay.update({ outcome, finishedAt })
        changed = true
      }
      return changed
    }
    const before = await Read.findOne({ where: { userId, source, externalId: key } })
    if (!before || before.get('outcome') !== outcome || (before.get('finishedAt') as Date | null)?.getTime() !== finishedAt?.getTime()) {
      await upsertJournalRead({ userId, workId, outcome, startedAt, finishedAt, source, externalId: key })
      changed = true
    }
  }
  return changed
}

/* ------------------------------------------------------------------ highlights */

const digest = (a: Annotation) => createHash('sha256').update(`${a.get('text') ?? ''}\u0000${a.get('note') ?? ''}`).digest('hex')

async function highlights(host: PluginHost, account: TrackerAccount, result: SyncResult) {
  const userId = account.get('userId') as string
  const accountId = account.get('id') as string
  const rows = await Annotation.findAll({ where: { userId, deletedAt: null, text: { [Op.ne]: null } }, order: [['createdAt', 'ASC']] })
  const sent = new Map((await TrackerExport.findAll({ where: { accountId } })).map((x) => [x.get('annotationId') as string, x]))
  const todo = rows.filter((a) => (a.get('text') as string).trim() && sent.get(a.get('id') as string)?.get('digest') !== digest(a))
  if (!todo.length) return
  const titles = new Map<string, { title: string; author?: string }>()
  for (const id of new Set(todo.map((a) => a.get('workId') as string | null).filter(Boolean) as string[])) {
    try {
      const w = await loadWork(id)
      titles.set(id, { title: w.get('title') as string, author: queryFor(w).author })
    } catch {
      // Removed book: the annotation keeps its own title.
    }
  }
  for (let i = 0; i < todo.length; i += 100) {
    const batch = todo.slice(i, i + 100)
    const items: TrackerHighlight[] = batch.map((a) => {
      const known = a.get('workId') ? titles.get(a.get('workId') as string) : undefined
      const book: { title: string; author?: string } = known ?? { title: (a.get('bookTitle') as string) ?? 'Untitled', author: (a.get('bookAuthor') as string) ?? undefined }
      const loc = /^(page|location):(\d+)/.exec((a.get('locator') as string) ?? '')
      return {
        id: a.get('id') as string,
        text: a.get('text') as string,
        note: (a.get('note') as string) ?? undefined,
        title: book.title,
        author: book.author,
        location: loc ? Number(loc[2]) : undefined,
        locationType: loc ? (loc[1] as 'page' | 'location') : undefined,
        chapter: (a.get('chapter') as string) ?? undefined,
        colour: (a.get('color') as string) ?? undefined,
        highlightedAt: (a.get('createdAt') as Date).toISOString()
      }
    })
    await callTracker(host, account, 'pushHighlights', [items])
    for (const a of batch) {
      const prev = sent.get(a.get('id') as string)
      if (prev) await prev.update({ digest: digest(a), sentAt: new Date() })
      else await TrackerExport.create({ accountId, annotationId: a.get('id'), digest: digest(a), sentAt: new Date() })
    }
    result.highlights += batch.length
  }
}

/* ------------------------------------------------------------------ one account */

/** Syncs one account: read the service's list back, send what changed here, then highlights. */
export function syncAccount(host: PluginHost, accountId: string, opts: { full?: boolean } = {}): Promise<SyncResult> {
  // The hourly round and a sync asked for by hand can meet on one account.
  return inTurn(`tracker:${accountId}`, () => syncOne(host, accountId, opts))
}

async function syncOne(host: PluginHost, accountId: string, opts: { full?: boolean }): Promise<SyncResult> {
  const account = await TrackerAccount.findByPk(accountId)
  if (!account) throw new Error('Account not found')
  if (account.get('status') !== 'linked') throw new Error('Link the account first')
  const manifest = await trackerManifest(account.get('pluginId') as string)
  if (!manifest) throw new Error('This tracker is no longer installed')
  const options = optionsFor(manifest, account.get('options') as TrackerOptions)
  const result: SyncResult = { pushed: 0, linked: 0, unmatched: 0, pulled: 0, applied: 0, pending: 0, highlights: 0, errors: [] }
  const startedAt = new Date()
  const since = opts.full ? null : ((account.get('lastSyncAt') as Date | null) ?? null)
  try {
    if (options.pull) {
      await pull(host, account, manifest, options, result)
      account.set('lastPullAt', new Date())
    }
    if (options.push) await push(host, account, manifest, options, since, result)
    if (options.highlights) await highlights(host, account, result)
    account.set({ lastSyncAt: startedAt, lastResult: { ...result, errors: result.errors.slice(0, 20) }, lastError: null })
    await account.save()
    return result
  } catch (err) {
    await account.reload()
    account.set({ lastError: err instanceof Error ? err.message : String(err), lastResult: { ...result, errors: result.errors.slice(0, 20) } })
    await account.save()
    throw err
  }
}
