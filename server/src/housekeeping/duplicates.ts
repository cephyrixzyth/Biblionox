import { mergeChallengeBooks } from '../journal/challenges.js'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, renameSync, rmdirSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { Op, QueryTypes, type Sequelize, type Transaction } from 'sequelize'
import { isbnKey, personKey, titleKey } from '../library/names.js'
import { mergeParents } from '../library/series-parent.js'
import { aliasKey } from '../library/people.js'
import { syncClasses } from '../library/classification.js'
import { syncGenres } from '../library/genres.js'
import { pathHash } from '../library/paths.js'
import {
  Contributor,
  Edition,
  File,
  HealthIgnore,
  Holding,
  Library,
  LibraryExclusion,
  MetadataValue,
  NameAlias,
  Series,
  Work,
  WorkContributor,
  WorkSeries
} from '../model/index.js'
import { mediaGroups } from './inbox.js'

/**
 * Finding the same book more than once, and putting it back together.
 *
 * A library scan makes a new book for every file or folder it hasn't seen, so the ebook and
 * audiobook of one title, or two downloads of the same audiobook, end up as separate books.
 * Here they are found by title and author (or a shared ISBN/ASIN), merged into one book, and any
 * extra copies of the same format taken out: either kept on disk but hidden from scans, or moved
 * to a trash folder in the library that is emptied after TRASH_DAYS.
 */

export interface DuplicateCopy {
  holdingId: string
  workId: string
  format: string
  fileType: string | null
  kind: string
  library: string | null
  folder: string | null
  files: number
  size: number
  durationSec: number | null
  readers: number
  createdAt: string
}

export interface DuplicateBook {
  id: string
  title: string
  subtitle: string | null
  authors: string[]
  series: string | null
  isbn: string | null
  hasDescription: boolean
  readers: number
  createdAt: string
}

export interface DuplicateGroup {
  id: string
  reason: 'same-file' | 'same-isbn' | 'same-title' | 'extra-copies'
  books: DuplicateBook[]
  copies: DuplicateCopy[]
  /** The book the others are merged into unless someone picks another. */
  keep: string
  /** Extra copies of the same format and file type: all but the biggest. */
  removeSuggested: string[]
}

export const TRASH_FOLDER = '.biblionox-trash'
// Pictures and notes next to a book, not the book itself.
const SIDECAR = /^(jpe?g|png|webp|gif|opf|nfo|txt|json|xml|cue|srt|vtt|lrc)$/
const SKIP_LIBRARY_TYPES = new Set(['periodicals', 'podcasts'])

export { isbnKey, personKey, titleKey } from '../library/names.js'

/** What two books are compared on. */
export interface BookFacts {
  authors?: Set<string>
  language?: string | null
  /** Place in each series, by series id or name. */
  series?: Map<string, string>
}

/** Two books with the same title are one book unless their authors, language or place in a series say otherwise. */
export function sameBook(a: BookFacts, b: BookFacts): boolean {
  if (a.authors?.size && b.authors?.size && ![...a.authors].some((x) => b.authors!.has(x))) return false
  const la = a.language
  const lb = b.language
  if (la && lb && la.slice(0, 2).toLowerCase() !== lb.slice(0, 2).toLowerCase()) return false
  if (a.series && b.series) for (const [series, pos] of a.series) if (b.series.has(series) && Number.parseFloat(b.series.get(series)!) !== Number.parseFloat(pos)) return false
  return true
}

/**
 * Finds the book a newly scanned file belongs to, so the ebook and audiobook of one title (or a
 * second copy) join the book that is already there instead of making another.
 */
export class BookMatcher {
  private byTitle = new Map<string, { id: string; facts: BookFacts }[]>()
  private byCode = new Map<string, string>()

  static async load(): Promise<BookMatcher> {
    const m = new BookMatcher()
    const skip = new Set<string>()
    const libraries = new Map((await Library.findAll({ attributes: ['id', 'type'] })).map((l) => [l.get('id') as string, l.get('type') as string]))
    const editions = await Edition.findAll({ attributes: ['id', 'workId', 'isbn', 'asin'] })
    const workOfEdition = new Map(editions.map((e) => [e.get('id') as string, e.get('workId') as string]))
    for (const h of await Holding.findAll({ attributes: ['editionId', 'libraryId'] })) {
      if (SKIP_LIBRARY_TYPES.has(libraries.get(h.get('libraryId') as string) ?? '')) skip.add(workOfEdition.get(h.get('editionId') as string) ?? '')
    }
    const authors = new Map<string, Set<string>>()
    for (const c of await WorkContributor.findAll({
      attributes: ['workId'],
      where: { role: { [Op.in]: ['author', 'writer'] } },
      include: [{ model: Contributor, as: 'contributor', attributes: ['name'] }]
    })) {
      const name = (c.get('contributor') as Contributor | undefined)?.get('name') as string | undefined
      if (name) authors.set(c.get('workId') as string, (authors.get(c.get('workId') as string) ?? new Set()).add(personKey(name)))
    }
    const series = new Map<string, Map<string, string>>()
    for (const s of await WorkSeries.findAll({ attributes: ['workId', 'position'], include: [{ model: Series, as: 'series', attributes: ['name'] }] })) {
      const pos = s.get('position') as string | null
      const name = (s.get('series') as Series | undefined)?.get('name') as string | undefined
      if (!pos || !name) continue
      series.set(s.get('workId') as string, (series.get(s.get('workId') as string) ?? new Map()).set(titleKey(name), pos.trim()))
    }
    for (const w of await Work.findAll({ attributes: ['id', 'title', 'language'] })) {
      const id = w.get('id') as string
      if (skip.has(id)) continue
      m.addKnown(id, w.get('title') as string, { authors: authors.get(id), language: w.get('language') as string | null, series: series.get(id) })
    }
    for (const e of editions) {
      if (skip.has(e.get('workId') as string)) continue
      for (const code of [isbnKey(e.get('isbn') as string | null), (e.get('asin') as string | null)?.trim().toUpperCase() || null]) if (code) m.byCode.set(code, e.get('workId') as string)
    }
    return m
  }

  addKnown(id: string, title: string, facts: BookFacts, codes: (string | null | undefined)[] = []) {
    const key = titleKey(title)
    if (key) this.byTitle.set(key, [...(this.byTitle.get(key) ?? []), { id, facts }])
    for (const raw of codes) {
      const code = isbnKey(raw) ?? (raw?.trim().toUpperCase() || null)
      if (code) this.byCode.set(code, id)
    }
  }

  /** The book this one is, if exactly one fits. */
  find(title: string, facts: BookFacts, codes: (string | null | undefined)[] = []): string | null {
    for (const raw of codes) {
      const hit = this.byCode.get(isbnKey(raw) ?? raw?.trim().toUpperCase() ?? '')
      if (hit) return hit
    }
    // Only when the new book names its author; a bare title is too weak to join on.
    if (!facts.authors?.size) return null
    const fits = (this.byTitle.get(titleKey(title)) ?? []).filter((c) => c.facts.authors?.size && sameBook(c.facts, facts))
    return fits.length === 1 ? fits[0].id : null
  }
}

const groupId = (parts: string[]) => `duplicate:${createHash('sha1').update([...parts].sort().join(',')).digest('hex').slice(0, 20)}`

async function inChunks<T>(ids: string[], load: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = []
  for (let i = 0; i < ids.length; i += 500) out.push(...(await load(ids.slice(i, i + 500))))
  return out
}

class Unions {
  private parent = new Map<string, string>()
  find(x: string): string {
    let p = this.parent.get(x) ?? x
    if (p !== x) {
      p = this.find(p)
      this.parent.set(x, p)
    }
    return p
  }
  join(a: string, b: string) {
    const ra = this.find(a)
    const rb = this.find(b)
    if (ra !== rb) this.parent.set(rb, ra)
  }
}

interface EditionRow {
  id: string
  workId: string
  format: string
  isbn: string | null
  asin: string | null
}
interface HoldingRow {
  id: string
  editionId: string
  libraryId: string
}
interface WorkRow {
  id: string
  title: string
  language: string | null
}

/**
 * Looks through the whole library for books that are there more than once. Ignored groups are left out.
 *
 * The first pass reads every book, so it asks for plain rows and only the columns it compares;
 * the rest (folders, sizes, dates) is loaded for the few books that turn out to be in a group.
 */
export async function findDuplicates(): Promise<DuplicateGroup[]> {
  const libraries = new Map((await Library.findAll({ attributes: ['id', 'name', 'type'] })).map((l) => [l.get('id') as string, l]))
  const editions = (await Edition.findAll({ attributes: ['id', 'workId', 'format', 'isbn', 'asin'], raw: true })) as unknown as EditionRow[]
  const holdings = (await Holding.findAll({ attributes: ['id', 'editionId', 'libraryId'], raw: true })) as unknown as HoldingRow[]
  const editionById = new Map(editions.map((e) => [e.id, e]))
  const holdingsByWork = new Map<string, HoldingRow[]>()
  const skipWork = new Set<string>()
  for (const h of holdings) {
    const e = editionById.get(h.editionId)
    if (!e) continue
    const type = libraries.get(h.libraryId)?.get('type') as string | undefined
    if (type && SKIP_LIBRARY_TYPES.has(type)) skipWork.add(e.workId)
    const list = holdingsByWork.get(e.workId)
    if (list) list.push(h)
    else holdingsByWork.set(e.workId, [h])
  }

  const works = ((await Work.findAll({ attributes: ['id', 'title', 'language'], raw: true })) as unknown as WorkRow[]).filter((w) => !skipWork.has(w.id))
  const credits = (await WorkContributor.findAll({
    attributes: ['workId'],
    where: { role: { [Op.in]: ['author', 'writer'] } },
    include: [{ model: Contributor, as: 'contributor', attributes: ['name'] }],
    raw: true
  })) as unknown as { workId: string; 'contributor.name': string | null }[]
  const authorsOf = new Map<string, Set<string>>()
  for (const c of credits) {
    const name = c['contributor.name']
    if (!name) continue
    authorsOf.set(c.workId, (authorsOf.get(c.workId) ?? new Set()).add(personKey(name)))
  }
  const seriesOf = new Map<string, Map<string, string>>()
  for (const s of (await WorkSeries.findAll({ attributes: ['workId', 'seriesId', 'position'], raw: true })) as unknown as { workId: string; seriesId: string; position: string | null }[]) {
    if (!s.position) continue
    seriesOf.set(s.workId, (seriesOf.get(s.workId) ?? new Map()).set(s.seriesId, s.position.trim()))
  }

  const factsOf = (w: WorkRow): BookFacts => ({ authors: authorsOf.get(w.id), language: w.language, series: seriesOf.get(w.id) })

  const unions = new Unions()
  const reason = new Map<string, DuplicateGroup['reason']>()
  const byTitle = new Map<string, WorkRow[]>()
  for (const w of works) {
    const key = titleKey(w.title)
    if (!key) continue
    const list = byTitle.get(key)
    if (list) list.push(w)
    else byTitle.set(key, [w])
  }
  for (const list of byTitle.values()) {
    if (list.length < 2 || list.length > 200) continue
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) if (sameBook(factsOf(list[i]), factsOf(list[j]))) unions.join(list[i].id, list[j].id)
  }
  // A shared ISBN or ASIN is the same book whatever the titles say. One used by many books is a placeholder.
  const workIds = new Set(works.map((w) => w.id))
  const byCode = new Map<string, Set<string>>()
  const isbnOf = new Map<string, string>()
  for (const e of editions) {
    if (!workIds.has(e.workId)) continue
    if (e.isbn && !isbnOf.has(e.workId)) isbnOf.set(e.workId, e.isbn)
    for (const code of [isbnKey(e.isbn), e.asin?.trim().toUpperCase() || null]) {
      if (code) byCode.set(code, (byCode.get(code) ?? new Set()).add(e.workId))
    }
  }
  for (const ids of byCode.values()) {
    if (ids.size < 2 || ids.size > 5) continue
    const [first, ...rest] = [...ids]
    for (const id of rest) {
      if (unions.find(first) !== unions.find(id)) reason.set(id, 'same-isbn')
      unions.join(first, id)
    }
  }

  // Byte-for-byte the same file (imports bring a content hash) is the same book.
  const workOfHolding = new Map<string, string>()
  for (const [workId, hs] of holdingsByWork) for (const h of hs) workOfHolding.set(h.id, workId)
  const byHash = new Map<string, Set<string>>()
  for (const f of (await File.findAll({ attributes: ['holdingId', 'contentHash'], where: { contentHash: { [Op.ne]: null } }, raw: true })) as unknown as { holdingId: string; contentHash: string }[]) {
    const workId = workOfHolding.get(f.holdingId)
    if (workId && workIds.has(workId)) byHash.set(f.contentHash, (byHash.get(f.contentHash) ?? new Set()).add(workId))
  }
  for (const ids of byHash.values()) {
    const [first, ...rest] = [...ids]
    for (const id of rest) {
      if (unions.find(first) !== unions.find(id)) reason.set(id, 'same-file')
      unions.join(first, id)
    }
  }

  const groups = new Map<string, string[]>()
  for (const id of workIds) {
    const root = unions.find(id)
    const list = groups.get(root)
    if (list) list.push(id)
    else groups.set(root, [id])
  }

  // The details only for the books that are in a group, or that hold more than one copy of a format.
  const formatCount = (id: string) => {
    const seen = new Set<string>()
    for (const h of holdingsByWork.get(id) ?? []) {
      const f = editionById.get(h.editionId)!.format
      if (seen.has(f)) return true
      seen.add(f)
    }
    return false
  }
  const candidates = [...groups.values()].filter((ids) => ids.length > 1 || formatCount(ids[0]))
  if (!candidates.length) return []
  const candidateHoldings = candidates.flat().flatMap((id) => (holdingsByWork.get(id) ?? []).map((h) => h.id))
  const holdingDetail = new Map(
    (await inChunks(candidateHoldings, (chunk) => Holding.findAll({ attributes: ['id', 'kind', 'folder', 'createdAt'], where: { id: { [Op.in]: chunk } } }))).map((h) => [h.get('id') as string, h])
  )
  const files = await inChunks(candidateHoldings, (chunk) =>
    File.findAll({ attributes: ['holdingId', 'path', 'size', 'durationSec'], where: { holdingId: { [Op.in]: chunk } } })
  )
  const filesOf = new Map<string, File[]>()
  for (const f of files) filesOf.set(f.get('holdingId') as string, [...(filesOf.get(f.get('holdingId') as string) ?? []), f])
  const readersRows = await inChunks(candidateHoldings, (chunk) =>
    Work.sequelize!.query<{ holdingId: string; n: number }>(
      `SELECT ${q('holdingId')}, COUNT(DISTINCT ${q('userId')}) AS ${q('n')} FROM ${q('progress_events')} WHERE ${q('holdingId')} IN (:chunk) GROUP BY ${q('holdingId')}`,
      { replacements: { chunk }, type: QueryTypes.SELECT }
    )
  )
  const readers = new Map(readersRows.map((r) => [r.holdingId, Number(r.n)]))
  const detail = new Map(
    (await inChunks(candidates.flat(), (chunk) => Work.findAll({ attributes: ['id', 'title', 'subtitle', 'description', 'createdAt'], where: { id: { [Op.in]: chunk } } }))).map((w) => [
      w.get('id') as string,
      w
    ])
  )
  const wanted = new Set(candidates.flat())
  const authorNames = new Map<string, string[]>()
  for (const c of credits) {
    const name = c['contributor.name']
    if (name && wanted.has(c.workId)) authorNames.set(c.workId, [...(authorNames.get(c.workId) ?? []), name])
  }

  const ignored = new Set((await HealthIgnore.findAll({ attributes: ['issue'], where: { issue: { [Op.like]: 'duplicate:%' } } })).map((i) => i.get('issue') as string))
  const out: DuplicateGroup[] = []
  for (const ids of candidates) {
    const copies: DuplicateCopy[] = ids.flatMap((workId) =>
      (holdingsByWork.get(workId) ?? []).flatMap((row) => {
        const hid = row.id
        // Gone since the first pass (a scan or a merge running at the same time).
        const h = holdingDetail.get(hid)
        if (!h) return []
        const fs = filesOf.get(hid) ?? []
        const main = fs.map((f) => path.extname(f.get('path') as string).slice(1).toLowerCase()).find((x) => x && !SIDECAR.test(x)) ?? null
        const dur = fs.reduce((n, f) => n + (Number(f.get('durationSec')) || 0), 0)
        const copy: DuplicateCopy = {
          holdingId: hid,
          workId,
          format: editionById.get(row.editionId)!.format,
          fileType: main,
          kind: h.get('kind') as string,
          library: (libraries.get(row.libraryId)?.get('name') as string) ?? null,
          folder: (h.get('folder') as string | null) ?? (fs[0] ? path.dirname(fs[0].get('path') as string) : null),
          files: fs.length,
          size: fs.reduce((n, f) => n + (Number(f.get('size')) || 0), 0),
          durationSec: dur || null,
          readers: readers.get(hid) ?? 0,
          createdAt: new Date(h.get('createdAt') as Date).toISOString()
        }
        return [copy]
      })
    )
    const books: DuplicateBook[] = ids.flatMap((id) => {
      const w = detail.get(id)
      if (!w) return []
      const own = copies.filter((c) => c.workId === id)
      const isbn = isbnOf.get(id)
      return {
        id,
        title: w.get('title') as string,
        subtitle: (w.get('subtitle') as string | null) ?? null,
        authors: authorNames.get(id) ?? [],
        series: null,
        isbn: isbn ?? null,
        hasDescription: !!w.get('description'),
        readers: own.reduce((n, c) => n + c.readers, 0),
        createdAt: new Date(w.get('createdAt') as Date).toISOString()
      }
    })
    if (!books.length) continue
    // Keep the book people have read most, then the one with more copies and details, then the oldest.
    const keep = [...books].sort(
      (a, b) =>
        b.readers - a.readers ||
        copies.filter((c) => c.workId === b.id).length - copies.filter((c) => c.workId === a.id).length ||
        Number(b.hasDescription) - Number(a.hasDescription) ||
        a.createdAt.localeCompare(b.createdAt)
    )[0].id
    // Of files of one format and type, the biggest stays; paper copies are never suggested.
    const removeSuggested: string[] = []
    const byType = new Map<string, DuplicateCopy[]>()
    for (const c of copies) if (c.kind === 'local' && c.fileType) byType.set(`${c.format}:${c.fileType}`, [...(byType.get(`${c.format}:${c.fileType}`) ?? []), c])
    for (const list of byType.values()) {
      if (list.length < 2) continue
      const [, ...rest] = [...list].sort((a, b) => b.size - a.size || b.readers - a.readers || a.createdAt.localeCompare(b.createdAt))
      removeSuggested.push(...rest.map((c) => c.holdingId))
    }
    if (ids.length === 1 && !removeSuggested.length) continue
    // The suggested book first, then the rest oldest first, so lists and titles are stable.
    books.sort((a, b) => Number(b.id === keep) - Number(a.id === keep) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    const id = groupId(ids.length > 1 ? ids : copies.map((c) => c.holdingId))
    if (ignored.has(id)) continue
    const why: DuplicateGroup['reason'] = ids.length === 1 ? 'extra-copies' : ids.some((i) => reason.get(i) === 'same-file') ? 'same-file' : ids.some((i) => reason.get(i) === 'same-isbn') ? 'same-isbn' : 'same-title'
    out.push({ id, reason: why, books, copies, keep, removeSuggested })
  }
  return out.sort((a, b) => a.books[0].title.localeCompare(b.books[0].title))
}

function q(name: string) {
  return Work.sequelize!.getQueryInterface().quoteIdentifier(name)
}

/** Tables that point at a book, by workId. A test checks every such table in the database is listed. */
export const WORK_TABLES = [
  'activity_events',
  'annotations',
  'audio_feeds',
  'book_guides',
  'book_requests',
  'book_text',
  'book_text_files',
  'comic_chapters',
  'downloads',
  'editions',
  'history_pending',
  'inbox_items',
  'listening_settings',
  'narrations',
  'noctiflux_runs',
  'periodical_issues',
  'play_queue_items',
  'playlist_items',
  'pronunciations',
  'readalongs',
  'reading_groups',
  'reading_group_picks',
  'reading_shelf_items',
  'reads',
  'recommendations',
  'release_blocklist',
  'share_links',
  'store_titles',
  'vocabulary_words',
  'wanted_items',
  'work_contributors',
  'work_series',
  'work_genres',
  'work_media',
  'work_parts',
  'work_tags',
  'work_user_states',
  'book_impressions',
  'book_details',
  'web_articles',
  'serials'
] as const

/** Rows that may only be there once per book: the merged book's own row wins. */
const ONE_PER_BOOK: Record<string, string[]> = {
  playlist_items: ['playlistId'],
  reading_group_picks: ['groupId'],
  reading_shelf_items: ['shelfId'],
  work_tags: ['tag'],
  work_parts: ['title'],
  wanted_items: ['format'],
  work_user_states: ['userId'],
  book_impressions: ['userId'],
  book_details: ['userId'],
  listening_settings: ['userId'],
  work_contributors: ['contributorId', 'role'],
  work_series: ['seriesId'],
  recommendations: ['fromUserId', 'toUserId']
}

type Row = Record<string, unknown>

async function rows(table: string, cols: string[], workIds: string[], transaction: Transaction): Promise<Row[]> {
  return Work.sequelize!.query<Row>(`SELECT ${cols.map(q).join(', ')} FROM ${q(table)} WHERE ${q('workId')} IN (:workIds)`, {
    replacements: { workIds },
    type: QueryTypes.SELECT,
    transaction
  })
}

/** Reading states: the kept book's own wins, but a rating, review or favourite from the other isn't lost. */
async function mergeUserStates(keep: string, drop: string[], transaction: Transaction) {
  const cols = ['id', 'userId', 'workId', 'status', 'rating', 'review', 'favourite', 'wantPrint', 'wantPrintAt']
  const all = await rows('work_user_states', cols, [keep, ...drop], transaction)
  const kept = new Map(all.filter((r) => r.workId === keep).map((r) => [r.userId as string, r]))
  for (const r of all.filter((x) => x.workId !== keep)) {
    const mine = kept.get(r.userId as string)
    if (!mine) continue
    const fill: Row = {}
    for (const c of ['status', 'rating', 'review'] as const) if (mine[c] == null && r[c] != null) fill[c] = r[c]
    if (r.favourite && !mine.favourite) fill.favourite = true
    if (r.wantPrint && !mine.wantPrint) Object.assign(fill, { wantPrint: true, wantPrintAt: r.wantPrintAt })
    if (Object.keys(fill).length) await Work.sequelize!.getQueryInterface().bulkUpdate('work_user_states', fill, { id: mine.id }, { transaction })
  }
}

/**
 * Merges books into one: their formats, copies, progress, highlights, shelves and history all
 * move to the kept book, and the others are removed. Nothing on disk changes.
 */
export async function mergeWorks(sequelize: Sequelize, keep: string, others: string[], outer?: Transaction): Promise<{ merged: number }> {
  const drop = [...new Set(others)].filter((id) => id !== keep)
  if (!drop.length) return { merged: 0 }
  const run = async (transaction: Transaction) => {
    const qi = sequelize.getQueryInterface()
    const kept = await Work.findByPk(keep, { transaction })
    if (!kept) throw Object.assign(new Error('The book to keep is not in the library'), { name: 'NotFound' })
    const gone = await Work.findAll({ where: { id: { [Op.in]: drop } }, transaction })
    if (gone.length !== drop.length) throw Object.assign(new Error('One of the books is no longer in the library'), { name: 'NotFound' })

    await mergeUserStates(keep, drop, transaction)
    await mergeChallengeBooks(keep, drop, transaction)
    for (const [table, cols] of Object.entries(ONE_PER_BOOK)) {
      const all = await rows(table, ['id', 'workId', ...cols], [keep, ...drop], transaction)
      const key = (r: Row) => cols.map((c) => String(r[c])).join('\0')
      const have = new Set(all.filter((r) => r.workId === keep).map(key))
      const clash: unknown[] = []
      for (const r of all.filter((x) => x.workId !== keep)) {
        if (have.has(key(r))) clash.push(r.id)
        else have.add(key(r))
      }
      for (let i = 0; i < clash.length; i += 500) await qi.bulkDelete(table, { id: { [Op.in]: clash.slice(i, i + 500) } }, { transaction })
    }
    // A periodical issue row is keyed by the book itself, so only one may move over.
    const issueRows = await rows('periodical_issues', ['workId'], [keep, ...drop], transaction)
    const spare = issueRows.some((r) => r.workId === keep) ? issueRows.map((r) => r.workId) : issueRows.slice(1).map((r) => r.workId)
    const spareDrop = spare.filter((id) => id !== keep)
    if (spareDrop.length) await qi.bulkDelete('periodical_issues', { workId: { [Op.in]: spareDrop } }, { transaction })
    for (const table of WORK_TABLES) await qi.bulkUpdate(table, { workId: keep }, { workId: { [Op.in]: drop } }, { transaction })

    // Details the kept book is missing come from the others; its own always win.
    const fill: Row = {}
    for (const c of ['subtitle', 'description', 'language'] as const) {
      if (kept.get(c)) continue
      const from = gone.find((g) => g.get(c))
      if (from) fill[c] = from.get(c)
    }
    const ids = { ...gone.reduce<Row>((acc, g) => ({ ...acc, ...((g.get('externalIds') as Row | null) ?? {}) }), {}), ...((kept.get('externalIds') as Row | null) ?? {}) }
    await kept.update({ ...fill, externalIds: ids, title: kept.get('title') }, { transaction })
    // A person's own corrections move over; provider snapshots of the removed books go with them.
    const keptFields = new Set(
      (await MetadataValue.findAll({ attributes: ['field'], where: { entityType: 'work', entityId: keep, source: 'user' }, transaction })).map((m) => m.get('field') as string)
    )
    for (const m of await MetadataValue.findAll({ where: { entityType: 'work', entityId: { [Op.in]: drop }, source: 'user' }, transaction })) {
      if (keptFields.has(m.get('field') as string)) continue
      keptFields.add(m.get('field') as string)
      await m.update({ entityId: keep }, { transaction })
    }
    await MetadataValue.destroy({ where: { entityType: 'work', entityId: { [Op.in]: drop } }, transaction })
    await syncGenres(keep, transaction)
    await syncClasses(keep, transaction)
    await HealthIgnore.destroy({ where: { issue: { [Op.in]: drop.map((id) => `missing-metadata:${id}`) } }, transaction })
    await Work.destroy({ where: { id: { [Op.in]: drop } }, transaction })
    return { merged: drop.length }
  }
  return outer ? run(outer) : sequelize.transaction(run)
}

/** Reading data that follows a removed copy to the copy that stays, so nobody loses their place. */
const FOLLOWS_COPY = ['progress_events', 'reading_sessions', 'annotations', 'play_queue_items'] as const

export interface RemoveResult {
  removed: number
  trashed: number
  hidden: number
  problems: string[]
}

/** The library folder a path is in, if any. */
function libraryRoot(p: string, folders: string[]): string | null {
  const abs = path.resolve(p)
  return folders.map((f) => path.resolve(f)).find((root) => abs.startsWith(root + path.sep)) ?? null
}

function moveInto(src: string, root: string, stamp: string) {
  const dest = path.join(root, TRASH_FOLDER, stamp, path.relative(root, src))
  mkdirSync(path.dirname(dest), { recursive: true })
  const target = existsSync(dest) ? `${dest}.${Date.now()}` : dest
  renameSync(src, target)
}

/** Removes empty folders from `dir` up to (not including) `root`. */
function pruneEmpty(dir: string, root: string) {
  let at = path.resolve(dir)
  while (at.startsWith(root + path.sep)) {
    try {
      if (readdirSync(at).length) return
      rmdirSync(at)
    } catch {
      return
    }
    at = path.dirname(at)
  }
}

/**
 * Takes copies out of the library. With `deleteFiles`, their files move to the library's trash
 * folder (emptied after TRASH_DAYS); otherwise they stay where they are and scans skip them.
 * Progress, highlights and the play queue move to a remaining copy of the same format.
 */
export async function removeCopies(
  sequelize: Sequelize,
  holdingIds: string[],
  options: { deleteFiles?: boolean; reason?: string; excludeMissing?: boolean } = {}
): Promise<RemoveResult> {
  const result: RemoveResult = { removed: 0, trashed: 0, hidden: 0, problems: [] }
  const ids = [...new Set(holdingIds)]
  if (!ids.length) return result
  const qi = sequelize.getQueryInterface()
  const libraries = new Map((await Library.findAll({ attributes: ['id', 'folders'] })).map((l) => [l.get('id') as string, (l.get('folders') as string[] | null) ?? []]))
  const stamp = new Date().toISOString().slice(0, 10)
  for (const holdingId of ids) {
    const holding = await Holding.findByPk(holdingId, { include: [{ model: Edition, as: 'edition', attributes: ['id', 'workId', 'format'] }] })
    if (!holding) continue
    const edition = holding.get('edition') as Edition
    const files = await File.findAll({ where: { holdingId } })
    // Another copy of the same book and format, which keeps the reading data.
    const siblings = await Holding.findAll({
      attributes: ['id'],
      where: { id: { [Op.notIn]: ids } },
      include: [{ model: Edition, as: 'edition', attributes: [], where: { workId: edition.get('workId'), format: edition.get('format') } }]
    })
    const heir = siblings[0]?.get('id') as string | undefined

    if (options.deleteFiles && files.length) {
      const root = libraryRoot(files[0].get('path') as string, libraries.get(holding.get('libraryId') as string) ?? [])
      if (!root) {
        result.problems.push(`${path.basename(files[0].get('path') as string)}: not inside a library folder, so it was left on disk`)
      } else {
        try {
          const own = new Set(files.map((f) => path.resolve(f.get('path') as string)))
          const folder = holding.get('folder') ? path.resolve(holding.get('folder') as string) : null
          // A folder of its own, with no other book in it, goes whole (cover and sidecar files too).
          const wholeFolder =
            folder && folder !== root && folder.startsWith(root + path.sep) && existsSync(folder) && statSync(folder).isDirectory() &&
            (await mediaGroups(folder)).every((g) => g.files.every((f) => own.has(path.resolve(f))))
          if (wholeFolder) {
            moveInto(folder, root, stamp)
            pruneEmpty(path.dirname(folder), root)
          } else {
            for (const f of own) if (existsSync(f)) moveInto(f, root, stamp)
            pruneEmpty(path.dirname([...own][0]), root)
          }
          result.trashed += files.length
        } catch (err) {
          result.problems.push(`${path.basename(files[0].get('path') as string)}: ${err instanceof Error ? err.message : String(err)}`)
          continue
        }
      }
    }
    const forget = sequelize.transaction(async (transaction) => {
      if (heir) for (const table of FOLLOWS_COPY) await qi.bulkUpdate(table, { holdingId: heir }, { holdingId }, { transaction })
      for (const f of files) {
        const p = f.get('path') as string
        // A file on a drive that is away for now can be told to stay out too.
        if (options.excludeMissing || existsSync(p)) {
          await LibraryExclusion.findOrCreate({ where: { pathHash: pathHash(p) }, defaults: { pathHash: pathHash(p), path: p, reason: options.reason ?? 'duplicate' }, transaction })
          result.hidden++
        }
      }
      await File.destroy({ where: { holdingId }, transaction })
      await holding.destroy({ transaction })
      if (!(await Holding.count({ where: { editionId: edition.get('id') }, transaction }))) await Edition.destroy({ where: { id: edition.get('id') }, transaction })
    })
    try {
      await forget
    } catch (err) {
      // The files may already be in the trash folder. Say so and carry on with the other copies:
      // the library still lists this one, Health shows it as missing, and removing it again finishes the job.
      console.error('remove copies: could not take the copy out of the library', err)
      result.problems.push(`${files[0] ? path.basename(files[0].get('path') as string) : holdingId}: could not be taken out of the library${options.deleteFiles ? ' (its files may already be in the trash folder)' : ''}. Try again.`)
      continue
    }
    result.removed++
  }
  return result
}

/** Files that scans skip because they were removed from the library on purpose. */
export async function exclusions() {
  return (await LibraryExclusion.findAll({ order: [['createdAt', 'DESC']], limit: 2000 })).map((x) => ({
    pathHash: x.get('pathHash') as string,
    path: x.get('path') as string,
    reason: x.get('reason') as string,
    createdAt: x.get('createdAt') as Date
  }))
}

/** Days removed files stay in a library's trash folder, from TRASH_DAYS. 0 never empties it. */
export function trashDays(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.TRASH_DAYS
  if (raw === undefined || raw.trim() === '') return 30
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 30
}

/** Empties days in every library's trash folder older than TRASH_DAYS. */
export async function emptyOldTrash(env: NodeJS.ProcessEnv = process.env, now = new Date()): Promise<number> {
  const days = trashDays(env)
  if (!days) return 0
  const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10)
  let emptied = 0
  for (const l of await Library.findAll({ attributes: ['folders'] })) {
    for (const folder of (l.get('folders') as string[] | null) ?? []) {
      const trash = path.join(path.resolve(folder), TRASH_FOLDER)
      if (!existsSync(trash)) continue
      for (const day of readdirSync(trash)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day >= cutoff) continue
        rmSync(path.join(trash, day), { recursive: true, force: true })
        emptied++
      }
      if (!readdirSync(trash).length) rmdirSync(trash)
    }
  }
  return emptied
}

export interface PeopleGroup {
  id: string
  kind: 'contributor' | 'series'
  members: { id: string; name: string; books: number }[]
  /** The spelling used most, which the others are merged into unless someone picks another. */
  keep: string
}

async function bookCounts(table: 'work_contributors' | 'work_series', column: 'contributorId' | 'seriesId') {
  const rowsOut = await Work.sequelize!.query<{ id: string; n: number }>(
    `SELECT ${q(column)} AS ${q('id')}, COUNT(DISTINCT ${q('workId')}) AS ${q('n')} FROM ${q(table)} GROUP BY ${q(column)}`,
    { type: QueryTypes.SELECT }
  )
  return new Map(rowsOut.map((r) => [r.id, Number(r.n)]))
}

/** People and series that are there under more than one spelling ("Rowe, Ada" and "Ada Rowe"). */
export async function findDuplicatePeople(): Promise<{ authors: PeopleGroup[]; series: PeopleGroup[] }> {
  const ignored = new Set((await HealthIgnore.findAll({ attributes: ['issue'], where: { issue: { [Op.like]: 'duplicate-name:%' } } })).map((i) => i.get('issue') as string))
  const build = (kind: 'contributor' | 'series', items: { id: string; name: string; key: string }[], counts: Map<string, number>) => {
    const byKey = new Map<string, { id: string; name: string; books: number }[]>()
    for (const it of items) {
      if (!it.key) continue
      byKey.set(it.key, [...(byKey.get(it.key) ?? []), { id: it.id, name: it.name, books: counts.get(it.id) ?? 0 }])
    }
    const out: PeopleGroup[] = []
    for (const members of byKey.values()) {
      if (members.length < 2) continue
      const id = `duplicate-name:${createHash('sha1').update(members.map((m) => m.id).sort().join(',')).digest('hex').slice(0, 20)}`
      if (ignored.has(id)) continue
      const keep = [...members].sort((a, b) => b.books - a.books || a.name.localeCompare(b.name))[0].id
      out.push({ id, kind, members, keep })
    }
    return out.sort((a, b) => a.members[0].name.localeCompare(b.members[0].name))
  }
  const people = (await Contributor.findAll({ attributes: ['id', 'name'] })).map((c) => ({ id: c.get('id') as string, name: c.get('name') as string, key: personKey(c.get('name') as string) }))
  // Series of one kind only: a story arc and a series may share a name on purpose.
  const series = (await Series.findAll({ attributes: ['id', 'name', 'kind'] })).map((s) => ({
    id: s.get('id') as string,
    name: s.get('name') as string,
    key: `${s.get('kind')}:${titleKey(s.get('name') as string)}`
  }))
  return {
    authors: build('contributor', people, await bookCounts('work_contributors', 'contributorId')),
    series: build('series', series, await bookCounts('work_series', 'seriesId'))
  }
}

/**
 * Merges spellings of one person or series into one. Their books, follows and wanted lists move
 * over, and the other spellings are remembered so scans and matches use the kept one from now on.
 */
export async function mergeNames(sequelize: Sequelize, kind: 'contributor' | 'series', keep: string, others: string[]): Promise<{ merged: number }> {
  const drop = [...new Set(others)].filter((id) => id !== keep)
  if (!drop.length) return { merged: 0 }
  return sequelize.transaction(async (transaction) => {
    const qi = sequelize.getQueryInterface()
    const Kind = kind === 'contributor' ? Contributor : Series
    const kept = await Kind.findByPk(keep, { transaction })
    if (!kept) throw Object.assign(new Error('The one to keep is gone'), { name: 'NotFound' })
    const gone = await Kind.findAll({ where: { id: { [Op.in]: drop } }, transaction })
    if (gone.length !== drop.length) throw Object.assign(new Error('One of them is gone already'), { name: 'NotFound' })
    if (kind === 'series' && gone.some((g) => g.get('kind') !== kept.get('kind'))) throw new Error('Only series of the same kind can be merged')
    const column = kind === 'contributor' ? 'contributorId' : 'seriesId'
    // Links that would be there twice after the merge go.
    const links: [string, string[]][] =
      kind === 'contributor'
        ? [
            ['work_contributors', ['workId', 'role']],
            ['edition_contributors', ['editionId', 'role']]
          ]
        : [['work_series', ['workId']]]
    for (const [table, cols] of links) {
      const all = await sequelize.query<Row>(`SELECT ${['id', column, ...cols].map(q).join(', ')} FROM ${q(table)} WHERE ${q(column)} IN (:ids)`, {
        replacements: { ids: [keep, ...drop] },
        type: QueryTypes.SELECT,
        transaction
      })
      const key = (r: Row) => cols.map((c) => String(r[c])).join('\0')
      const have = new Set(all.filter((r) => r[column] === keep).map(key))
      const clash: unknown[] = []
      for (const r of all.filter((x) => x[column] !== keep)) {
        if (have.has(key(r))) clash.push(r.id)
        else have.add(key(r))
      }
      for (let i = 0; i < clash.length; i += 500) await qi.bulkDelete(table, { id: { [Op.in]: clash.slice(i, i + 500) } }, { transaction })
      await qi.bulkUpdate(table, { [column]: keep }, { [column]: { [Op.in]: drop } }, { transaction })
    }
    const elsewhere = kind === 'contributor' ? ['follows'] : ['follows', 'comic_follows', 'periodical_issues']
    for (const table of elsewhere) await qi.bulkUpdate(table, { [column]: keep }, { [column]: { [Op.in]: drop } }, { transaction })

    const fill: Row = {}
    const fields = kind === 'contributor' ? ['sortName'] : ['description']
    for (const c of fields) if (!kept.get(c)) fill[c] = gone.find((g) => g.get(c))?.get(c) ?? null
    if (kind === 'series' && gone.some((g) => g.get('monitored'))) fill.monitored = true
    const ids = { ...gone.reduce<Row>((acc, g) => ({ ...acc, ...((g.get('externalIds') as Row | null) ?? {}) }), {}), ...((kept.get('externalIds') as Row | null) ?? {}) }
    await kept.update({ ...Object.fromEntries(Object.entries(fill).filter(([, v]) => v != null)), externalIds: ids }, { transaction })

    if (kind === 'series') await mergeParents(kept as Series, gone as Series[], transaction)

    // Every spelling now points at the kept one, including older aliases of the merged ones.
    await NameAlias.update({ targetId: keep }, { where: { kind, targetId: { [Op.in]: drop } }, transaction })
    for (const g of gone) {
      const nameKey = aliasKey(kind, g.get('name') as string)
      if (!nameKey) continue
      const existing = await NameAlias.findOne({ where: { kind, nameKey }, transaction })
      if (existing) await existing.update({ targetId: keep, name: g.get('name') }, { transaction })
      else await NameAlias.create({ kind, nameKey, name: g.get('name'), targetId: keep }, { transaction })
    }
    await MetadataValue.destroy({ where: { entityType: kind, entityId: { [Op.in]: drop } }, transaction })
    await Kind.destroy({ where: { id: { [Op.in]: drop } }, transaction })
    return { merged: drop.length }
  })
}
