import { Op } from 'sequelize'
import { Contributor, Edition, HistoryPending, ReadingShelf, ReadingShelfItem, Work, WorkContributor, type PendingHistory } from '../model/index.js'
import { norm } from '../plugins/builtin/meta-util.js'
import { journalState, setJournalState, toDate, upsertJournalRead } from './journal.js'

/* ------------------------------------------------------------------ CSV */

/** Parses CSV (RFC 4180: quoted fields, doubled quotes, newlines inside quotes) into rows of cells. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  const src = text.replace(/^\uFEFF/, '')
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"'
          i++
        } else quoted = false
      } else cell += ch
    } else if (ch === '"' && cell === '') quoted = true
    else if (ch === ',') {
      row.push(cell)
      cell = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else cell += ch
  }
  if (cell !== '' || row.length) {
    row.push(cell)
    rows.push(row)
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''))
}

/** One book from an export, in the shape both formats map to. */
export interface HistoryRow {
  externalId: string
  title: string
  authors: string[]
  isbns: string[]
  history: PendingHistory
}

export type HistoryFormat = 'goodreads' | 'storygraph'

/** Excel-style ="0123456789" ISBN cells, and plain ones. */
const isbnOf = (v: string | undefined) => {
  const s = (v ?? '').replace(/^="?|"$/g, '').replace(/[^0-9Xx]/g, '').toUpperCase()
  return s.length === 10 || s.length === 13 ? s : undefined
}

/** 2023/01/15, 2023-01-15 or 2023/01 to an ISO date. */
export function csvDate(v: string | undefined): string | undefined {
  const m = /^(\d{4})[/-](\d{1,2})(?:[/-](\d{1,2}))?/.exec((v ?? '').trim())
  if (!m) return undefined
  return `${m[1]}-${m[2].padStart(2, '0')}-${(m[3] ?? '1').padStart(2, '0')}`
}

const stars = (v: string | undefined) => {
  const n = Number((v ?? '').trim())
  return Number.isFinite(n) && n > 0 ? Math.min(5, Math.max(0.25, Math.round(n * 4) / 4)) : undefined
}

const splitList = (v: string | undefined) =>
  (v ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

/** Which app made the export, from its header row. */
export function detectFormat(header: string[]): HistoryFormat | null {
  const h = new Set(header.map((c) => c.trim()))
  if (h.has('Exclusive Shelf') && h.has('My Rating')) return 'goodreads'
  if (h.has('Read Status') && (h.has('Star Rating') || h.has('ISBN/UID'))) return 'storygraph'
  return null
}

const GOODREADS_STATUS: Record<string, PendingHistory['status']> = { read: 'finished', 'currently-reading': 'reading', 'to-read': 'want' }
const STORYGRAPH_STATUS: Record<string, PendingHistory['status']> = { read: 'finished', 'currently-reading': 'reading', 'to-read': 'want', 'did-not-finish': 'dnf', paused: 'paused' }
/** Shelves both apps have that are statuses, not lists. */
const BUILTIN_SHELVES = new Set(['read', 'currently-reading', 'to-read', 'did-not-finish', 'paused'])

export function goodreadsRow(get: (col: string) => string | undefined, line: number): HistoryRow | null {
  const title = get('Title')?.trim()
  if (!title) return null
  const authors = [get('Author'), ...splitList(get('Additional Authors'))].map((a) => a?.trim()).filter((a): a is string => !!a)
  const isbns = [isbnOf(get('ISBN13')), isbnOf(get('ISBN'))].filter((x): x is string => !!x)
  const shelf = (get('Exclusive Shelf') ?? '').trim()
  const status = GOODREADS_STATUS[shelf] ?? (shelf ? 'want' : undefined)
  const finished = csvDate(get('Date Read'))
  const count = Math.max(Number(get('Read Count') ?? 0) || 0, status === 'finished' ? 1 : 0)
  const reads: NonNullable<PendingHistory['reads']> = []
  // Goodreads keeps only the latest finish date; earlier re-reads come in without dates.
  for (let i = 1; i < count; i++) reads.push({ outcome: 'finished' })
  if (status === 'finished') reads.push({ outcome: 'finished', finishedAt: finished })
  if (status === 'reading') reads.push({ outcome: 'reading' })
  const shelves = splitList(get('Bookshelves')).filter((s) => !BUILTIN_SHELVES.has(s) && s !== shelf)
  const favourite = shelves.some((s) => /^favou?rites?$/i.test(s))
  return {
    externalId: get('Book Id')?.trim() || `line-${line}`,
    title: title.replace(/\s*\([^)]*#[\d.]+\)\s*$/, ''),
    authors,
    isbns,
    history: {
      status,
      rating: stars(get('My Rating')),
      review: get('My Review')?.trim() || undefined,
      reviewSpoilers: /true|yes/i.test(get('Spoiler') ?? ''),
      favourite: favourite || undefined,
      reads,
      shelves: shelves.filter((s) => !/^favou?rites?$/i.test(s)),
      isbns,
      authors
    }
  }
}

export function storygraphRow(get: (col: string) => string | undefined, line: number): HistoryRow | null {
  const title = get('Title')?.trim()
  if (!title) return null
  const authors = splitList(get('Authors'))
  const isbns = [isbnOf(get('ISBN/UID'))].filter((x): x is string => !!x)
  const status = STORYGRAPH_STATUS[(get('Read Status') ?? '').trim()]
  const reads: NonNullable<PendingHistory['reads']> = []
  // "2022/10/01-2022/10/09, 2023/05/02-2023/05/20": one range per read-through.
  for (const range of splitList(get('Dates Read'))) {
    const [a, b] = range.split(/\s*-\s*(?=\d{4})/)
    reads.push({ outcome: 'finished', startedAt: csvDate(a), finishedAt: csvDate(b ?? a) })
  }
  const count = Number(get('Read Count') ?? 0) || 0
  if (!reads.length && status === 'finished') reads.push({ outcome: 'finished', finishedAt: csvDate(get('Last Date Read')) })
  while (reads.length < count) reads.unshift({ outcome: 'finished' })
  if (status === 'reading') reads.push({ outcome: 'reading' })
  if (status === 'dnf') reads.push({ outcome: 'dnf', finishedAt: csvDate(get('Last Date Read')) })
  const tags = splitList(get('Tags'))
  return {
    externalId: isbns[0] ?? get('ISBN/UID')?.trim() ?? `line-${line}`,
    title,
    authors,
    isbns,
    history: {
      status,
      rating: stars(get('Star Rating')),
      review: get('Review')?.trim() || undefined,
      favourite: tags.some((t) => /^favou?rites?$/i.test(t)) || undefined,
      reads,
      shelves: tags.filter((t) => !/^favou?rites?$/i.test(t)),
      isbns,
      authors
    }
  }
}

export function readHistoryCsv(text: string): { format: HistoryFormat; rows: HistoryRow[] } {
  const table = parseCsv(text)
  if (!table.length) throw new Error('The file is empty')
  const header = table[0].map((c) => c.trim())
  const format = detectFormat(header)
  if (!format) throw new Error("This doesn't look like a Goodreads or StoryGraph export. Use the CSV file the app's export gives you.")
  const col = new Map(header.map((h, i) => [h, i]))
  const rows: HistoryRow[] = []
  table.slice(1).forEach((cells, i) => {
    const get = (name: string) => {
      const idx = col.get(name)
      return idx === undefined ? undefined : cells[idx]
    }
    const row = format === 'goodreads' ? goodreadsRow(get, i + 2) : storygraphRow(get, i + 2)
    if (row) rows.push(row)
  })
  return { format, rows }
}

/* ------------------------------------------------------------------ matching */

interface Index {
  byIsbn: Map<string, string>
  byTitle: Map<string, { id: string; authors: string[] }[]>
}

async function buildIndex(): Promise<Index> {
  const index: Index = { byIsbn: new Map(), byTitle: new Map() }
  for (const e of await Edition.findAll({ attributes: ['workId', 'isbn'], where: { isbn: { [Op.ne]: null } } })) index.byIsbn.set(String(e.get('isbn')).replace(/-/g, ''), e.get('workId') as string)
  const works = await Work.findAll({ attributes: ['id', 'title', 'subtitle', 'externalIds'], include: [{ model: WorkContributor, as: 'credits', include: [{ model: Contributor, as: 'contributor', attributes: ['name'] }] }] })
  for (const w of works) {
    const ids = (w.get('externalIds') as Record<string, string>) ?? {}
    if (ids.isbn) index.byIsbn.set(ids.isbn.replace(/-/g, ''), w.get('id') as string)
    const authors = ((w.get('credits') as WorkContributor[]) ?? []).map((c) => norm((c.get('contributor') as Contributor).get('name') as string))
    const titles = [w.get('title') as string]
    if (w.get('subtitle')) titles.push(`${w.get('title')}: ${w.get('subtitle')}`)
    for (const t of titles) {
      const k = norm(t)
      if (!index.byTitle.has(k)) index.byTitle.set(k, [])
      index.byTitle.get(k)!.push({ id: w.get('id') as string, authors })
    }
  }
  return index
}

const surname = (n: string) => n.split(' ').pop() ?? n

/** The library book a row is about: ISBN first, then title with an author's surname. */
function match(index: Index, title: string, authors: string[], isbns: string[]): string | null {
  for (const i of isbns) if (index.byIsbn.has(i)) return index.byIsbn.get(i)!
  // "Title: Subtitle" in exports matches a book stored with or without its subtitle.
  for (const t of [title, title.split(/[:(]/)[0]]) {
    const same = index.byTitle.get(norm(t)) ?? []
    const wanted = authors.map(norm).filter(Boolean)
    const hit = wanted.length ? same.filter((w) => w.authors.some((a) => wanted.some((x) => surname(a) === surname(x)))) : same
    if (hit.length === 1) return hit[0].id
  }
  return null
}

/* ------------------------------------------------------------------ applying */

/** Writes one book's imported history into the person's journal and shelves. */
export async function applyHistory(userId: string, workId: string, source: string, externalId: string, h: PendingHistory, opts: { overwrite?: boolean } = {}) {
  const current = await journalState(userId, workId)
  const change: Parameters<typeof setJournalState>[2] = {}
  const keep = (field: string) => !opts.overwrite && current?.get(field) !== null && current?.get(field) !== undefined
  if (h.status && !keep('status')) change.status = h.status
  if (h.rating && !keep('rating')) change.rating = h.rating
  if (h.review && !keep('review')) {
    change.review = h.review
    change.reviewSpoilers = !!h.reviewSpoilers
  }
  if (h.favourite) change.favourite = true
  if (Object.keys(change).length) await setJournalState(userId, workId, change)
  for (const [i, r] of (h.reads ?? []).entries()) {
    await upsertJournalRead({ userId, workId, outcome: r.outcome, startedAt: toDate(r.startedAt), finishedAt: toDate(r.finishedAt), source, externalId: `${externalId}:${i}` })
  }
  for (const name of h.shelves ?? []) {
    const clean = name.replace(/-/g, ' ').trim().slice(0, 120)
    if (!clean) continue
    const [shelf] = await ReadingShelf.findOrCreate({ where: { userId, name: clean, kind: 'manual' }, defaults: { userId, name: clean, kind: 'manual' } })
    await ReadingShelfItem.findOrCreate({ where: { shelfId: shelf.get('id'), workId }, defaults: { shelfId: shelf.get('id'), workId } })
  }
}

/** Keeps history for a book that isn't in the library yet (a second import updates it). */
export async function queuePending(userId: string, source: string, externalId: string, book: { title: string; author?: string; isbn?: string }, data: PendingHistory) {
  const values = { userId, source, externalId: externalId.slice(0, 120), title: book.title.slice(0, 500) || 'Untitled', author: book.author?.slice(0, 255) ?? null, isbn: book.isbn?.replace(/-/g, '').slice(0, 17) ?? null, data }
  const existing = await HistoryPending.findOne({ where: { userId, source, externalId: values.externalId } })
  if (existing) {
    if (existing.get('workId')) return existing
    return existing.update(values)
  }
  return HistoryPending.create(values)
}

export interface ImportReport {
  format: HistoryFormat
  books: number
  matched: number
  pending: number
  shelves: string[]
}

/** Imports a Goodreads or StoryGraph CSV export for one person. */
export async function importHistory(userId: string, csv: string, opts: { overwrite?: boolean } = {}): Promise<ImportReport> {
  const { format, rows } = readHistoryCsv(csv)
  const source = `csv-${format}`
  const index = await buildIndex()
  const report: ImportReport = { format, books: rows.length, matched: 0, pending: 0, shelves: [] }
  const shelves = new Set<string>()
  for (const row of rows) {
    for (const s of row.history.shelves ?? []) shelves.add(s)
    const workId = match(index, row.title, row.authors, row.isbns)
    if (workId) {
      await applyHistory(userId, workId, source, row.externalId, row.history, opts)
      report.matched++
    } else {
      await queuePending(userId, source, row.externalId, { title: row.title, author: row.authors[0], isbn: row.isbns[0] }, row.history)
      report.pending++
    }
  }
  report.shelves = [...shelves].sort()
  return report
}

/**
 * Applies kept history to books that have since arrived. Runs after imports, on each tracker
 * sync round, and when someone asks.
 */
export async function applyPending(userId?: string): Promise<number> {
  const rows = await HistoryPending.findAll({ where: { workId: null, ...(userId ? { userId } : {}) } })
  if (!rows.length) return 0
  const index = await buildIndex()
  let applied = 0
  for (const p of rows) {
    const data = (p.get('data') as PendingHistory) ?? {}
    const workId = match(index, p.get('title') as string, data.authors ?? (p.get('author') ? [p.get('author') as string] : []), [...(data.isbns ?? []), ...(p.get('isbn') ? [p.get('isbn') as string] : [])])
    if (!workId) continue
    await applyHistory(p.get('userId') as string, workId, p.get('source') as string, p.get('externalId') as string, data)
    p.set({ workId, appliedAt: new Date() })
    await p.save()
    applied++
  }
  return applied
}
