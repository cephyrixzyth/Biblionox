import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Sequelize } from 'sequelize'
import sqlite3 from 'sqlite3'
import { addWork, type EditionInput } from '../library/catalog.js'
import { effective, recordProvider } from '../library/metadata.js'
import {
  Contributor,
  Edition,
  Holding,
  ImportMap,
  Library,
  LIBRARY_FORMATS,
  Series,
  Work,
  WorkContributor,
  WorkSeries,
  type Format,
  type LibraryType
} from '../model/index.js'
import { buildOpf, parseOpf } from './opf.js'

const SOURCE = 'calibre'
/** Provider name for values read from calibre, so later edits and lookups can override them. */
export const CALIBRE_PROVIDER = 'calibre'

const FORMAT_OF: Record<string, Format> = {
  EPUB: 'ebook', KEPUB: 'ebook', PDF: 'ebook', MOBI: 'ebook', AZW3: 'ebook', AZW: 'ebook', FB2: 'ebook', TXT: 'ebook', DOCX: 'ebook', RTF: 'ebook',
  CBZ: 'comic', CBR: 'comic', CB7: 'comic',
  M4B: 'audiobook', MP3: 'audiobook', M4A: 'audiobook'
}

export interface CalibreBook {
  id: number
  uuid?: string
  title: string
  sortTitle?: string
  path: string
  authors: string[]
  series?: string
  seriesIndex?: string
  publisher?: string
  pubdate?: string
  language?: string
  description?: string
  tags: string[]
  identifiers: Record<string, string>
  formats: { format: string; file: string; size?: number }[]
  hasCover: boolean
}

function open(file: string) {
  return new Promise<sqlite3.Database>((resolve, reject) => {
    const d = new sqlite3.Database(file, sqlite3.OPEN_READONLY, (err) => (err ? reject(err) : resolve(d)))
  })
}

const all = <T>(db: sqlite3.Database, sql: string) =>
  new Promise<T[]>((resolve, reject) => db.all(sql, (err, rows) => (err ? reject(err) : resolve(rows as T[]))))

/** A calibre date of 0101-01-01 means "not set". */
const calibreDate = (s: string | null | undefined) => (s && !s.startsWith('0101') ? s.slice(0, 10) : undefined)

/** Reads every book from a calibre library's metadata.db, read-only. */
export async function readCalibreDatabase(root: string): Promise<CalibreBook[]> {
  const db = await open(path.join(root, 'metadata.db'))
  try {
    const books = await all<{ id: number; title: string; sort: string; path: string; pubdate: string; series_index: number; uuid: string; has_cover: number }>(
      db,
      'SELECT id, title, sort, path, pubdate, series_index, uuid, has_cover FROM books ORDER BY id'
    )
    const authors = await all<{ book: number; name: string }>(db, 'SELECT l.book, a.name FROM books_authors_link l JOIN authors a ON a.id = l.author ORDER BY l.id')
    const series = await all<{ book: number; name: string }>(db, 'SELECT l.book, s.name FROM books_series_link l JOIN series s ON s.id = l.series')
    const publishers = await all<{ book: number; name: string }>(db, 'SELECT l.book, p.name FROM books_publishers_link l JOIN publishers p ON p.id = l.publisher')
    const languages = await all<{ book: number; code: string }>(db, 'SELECT l.book, g.lang_code AS code FROM books_languages_link l JOIN languages g ON g.id = l.lang_code ORDER BY l.item_order')
    const tags = await all<{ book: number; name: string }>(db, 'SELECT l.book, t.name FROM books_tags_link l JOIN tags t ON t.id = l.tag')
    const comments = await all<{ book: number; text: string }>(db, 'SELECT book, text FROM comments')
    const identifiers = await all<{ book: number; type: string; val: string }>(db, 'SELECT book, type, val FROM identifiers')
    const data = await all<{ book: number; format: string; name: string; size: number }>(db, 'SELECT book, format, name, uncompressed_size AS size FROM data')
    const by = <T extends { book: number }>(rows: T[]) => {
      const m = new Map<number, T[]>()
      for (const r of rows) m.set(r.book, [...(m.get(r.book) ?? []), r])
      return m
    }
    const [a, s, p, l, t, c, i, d] = [by(authors), by(series), by(publishers), by(languages), by(tags), by(comments), by(identifiers), by(data)]
    return books.map((b) => ({
      id: b.id,
      uuid: b.uuid,
      title: b.title,
      sortTitle: b.sort,
      path: b.path,
      authors: (a.get(b.id) ?? []).map((x) => x.name.replace(/\|/g, ',')),
      series: s.get(b.id)?.[0]?.name,
      seriesIndex: s.get(b.id) ? String(b.series_index) : undefined,
      publisher: p.get(b.id)?.[0]?.name,
      pubdate: calibreDate(b.pubdate),
      language: l.get(b.id)?.[0]?.code,
      description: c.get(b.id)?.[0]?.text,
      tags: (t.get(b.id) ?? []).map((x) => x.name),
      identifiers: Object.fromEntries((i.get(b.id) ?? []).map((x) => [x.type.toLowerCase(), x.val])),
      formats: (d.get(b.id) ?? []).map((x) => ({ format: x.format.toUpperCase(), file: `${x.name}.${x.format.toLowerCase()}`, size: x.size })),
      hasCover: !!b.has_cover
    }))
  } finally {
    await new Promise<void>((resolve) => db.close(() => resolve()))
  }
}

/** Without a metadata.db, reads the metadata.opf in each Author/Title folder instead. */
export function readCalibreFolders(root: string): CalibreBook[] {
  const out: CalibreBook[] = []
  let n = 0
  for (const author of readdirSync(root, { withFileTypes: true })) {
    if (!author.isDirectory() || author.name.startsWith('.')) continue
    for (const book of readdirSync(path.join(root, author.name), { withFileTypes: true })) {
      if (!book.isDirectory()) continue
      const rel = path.join(author.name, book.name)
      const opf = path.join(root, rel, 'metadata.opf')
      if (!existsSync(opf)) continue
      const d = parseOpf(readFileSync(opf, 'utf8'))
      if (!d.title) continue
      const files = readdirSync(path.join(root, rel)).filter((f) => FORMAT_OF[path.extname(f).slice(1).toUpperCase()])
      out.push({
        id: ++n,
        uuid: d.identifiers.uuid,
        title: d.title,
        sortTitle: d.sortTitle,
        path: rel,
        authors: d.authors,
        series: d.series,
        seriesIndex: d.seriesIndex,
        publisher: d.publisher,
        pubdate: d.date?.slice(0, 10),
        language: d.language,
        description: d.description,
        tags: d.subjects,
        identifiers: Object.fromEntries(Object.entries(d.identifiers).filter(([k]) => k !== 'uuid')),
        formats: files.map((f) => ({ format: path.extname(f).slice(1).toUpperCase(), file: f, size: statSync(path.join(root, rel, f)).size })),
        hasCover: existsSync(path.join(root, rel, 'cover.jpg'))
      })
    }
  }
  return out
}

export interface CalibreImportReport {
  books: number
  created: number
  skipped: number
  unsupported: number
  missingFiles: number
}

/**
 * Adds a calibre library in place: files stay where calibre keeps them. Running it again only
 * adds books that weren't imported before.
 */
export async function importCalibreLibrary(sequelize: Sequelize, root: string, libraryId: string): Promise<CalibreImportReport> {
  const library = await Library.findByPk(libraryId)
  if (!library) throw new Error('Library not found')
  if (!existsSync(root)) throw new Error('That folder does not exist')
  const allowed = LIBRARY_FORMATS[library.get('type') as LibraryType]
  const hasDb = existsSync(path.join(root, 'metadata.db'))
  const books = hasDb ? await readCalibreDatabase(root) : readCalibreFolders(root)
  const report: CalibreImportReport = { books: books.length, created: 0, skipped: 0, unsupported: 0, missingFiles: 0 }
  // Folder mode has no stable ids, so the book path is the key there.
  const key = (b: CalibreBook) => (hasDb ? `${b.uuid ?? b.id}` : `path:${b.path}`)

  const folders = (library.get('folders') as string[]) ?? []
  if (!folders.some((f) => path.resolve(f) === path.resolve(root))) {
    library.set('folders', [...folders, path.resolve(root)])
    await library.save()
  }

  for (const b of books) {
    if (await ImportMap.findOne({ where: { source: SOURCE, sourceType: 'book', sourceId: key(b) } })) {
      report.skipped++
      continue
    }
    const folder = path.join(root, b.path)
    // The book's folder comes from calibre's database; one that points outside the library is not followed.
    const inside = path.relative(path.resolve(root), path.resolve(folder))
    if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) {
      report.missingFiles++
      continue
    }
    const byFormat = new Map<Format, { path: string; size?: number; mime?: string }[]>()
    for (const f of b.formats) {
      const format = FORMAT_OF[f.format]
      if (!format || !allowed.includes(format)) {
        report.unsupported++
        continue
      }
      const file = path.join(folder, f.file)
      if (!existsSync(file)) {
        report.missingFiles++
        continue
      }
      byFormat.set(format, [...(byFormat.get(format) ?? []), { path: file, size: f.size }])
    }
    if (b.hasCover && existsSync(path.join(folder, 'cover.jpg')) && byFormat.size) {
      const first = [...byFormat.values()][0]
      first.push({ path: path.join(folder, 'cover.jpg'), mime: 'image/jpeg' })
    }
    if (!byFormat.size) continue
    const editions: EditionInput[] = [...byFormat.entries()].map(([format, files]) => ({
      format,
      isbn: b.identifiers.isbn,
      asin: b.identifiers.amazon ?? b.identifiers.asin ?? b.identifiers.mobi_asin,
      publisher: b.publisher,
      releaseDate: b.pubdate,
      language: b.language,
      holdings: [{ kind: 'local', libraryId, folder, files }]
    }))
    const work = await sequelize.transaction(async (t) => {
      const externalIds = Object.fromEntries(Object.entries(b.identifiers).filter(([k]) => !['isbn', 'amazon', 'asin', 'mobi_asin'].includes(k)))
      if (b.uuid) externalIds.calibre = b.uuid
      const work = await addWork(
        sequelize,
        {
          title: b.title,
          sortTitle: b.sortTitle,
          description: b.description,
          language: b.language,
          externalIds,
          contributors: b.authors.map((name) => ({ name, role: 'author' as const })),
          series: b.series ? [{ name: b.series, position: b.seriesIndex }] : [],
          editions
        },
        t
      )
      await ImportMap.create({ source: SOURCE, sourceType: 'book', sourceId: key(b), targetType: 'work', targetId: work.get('id') }, { transaction: t })
      return work.get('id') as string
    })
    if (b.tags.length) await recordProvider('work', work, CALIBRE_PROVIDER, 'subjects', b.tags)
    report.created++
  }
  return report
}

/**
 * Writes metadata.opf into each folder that holds this work, using the values shown in the app
 * (your edits first, then providers in priority order).
 */
export async function writeOpfForWork(workId: string, providerPriority: string[] = []): Promise<string[]> {
  const work = await Work.findByPk(workId, {
    include: [
      { model: WorkContributor, as: 'credits', include: [{ model: Contributor, as: 'contributor' }] },
      { model: WorkSeries, as: 'seriesLinks', include: [{ model: Series, as: 'series' }] },
      { model: Edition, as: 'editions', include: [{ model: Holding, as: 'holdings' }] }
    ]
  })
  if (!work) throw new Error('Work not found')
  const pick = async (field: string, fallback: unknown) => (await effective('work', workId, field, [...providerPriority, CALIBRE_PROVIDER], fallback)).value
  const credits = ((work.get('credits') as WorkContributor[]) ?? []).slice().sort((a, b) => (a.get('position') as number) - (b.get('position') as number))
  const editions = (work.get('editions') as Edition[]) ?? []
  const first = editions.find((e) => e.get('isbn')) ?? editions[0]
  const link = ((work.get('seriesLinks') as WorkSeries[]) ?? [])[0]
  const externalIds = { ...((work.get('externalIds') as Record<string, string>) ?? {}) }
  const uuid = externalIds.calibre
  delete externalIds.calibre
  const identifiers: Record<string, string> = { ...externalIds }
  if (first?.get('isbn')) identifiers.isbn = first.get('isbn') as string
  if (first?.get('asin')) identifiers.amazon = first.get('asin') as string
  const xml = buildOpf({
    uuid,
    title: (await pick('title', work.get('title'))) as string,
    sortTitle: work.get('sortTitle') as string,
    authors: credits.filter((c) => ['author', 'writer'].includes(c.get('role') as string)).map((c) => (c.get('contributor') as Contributor).get('name') as string),
    description: ((await pick('description', work.get('description'))) as string) ?? undefined,
    publisher: ((await pick('publisher', first?.get('publisher'))) as string) ?? undefined,
    date: ((await pick('publishedDate', first?.get('releaseDate'))) as string) ?? undefined,
    language: (work.get('language') as string) ?? undefined,
    subjects: ((await pick('subjects', [])) as string[]) ?? [],
    identifiers,
    series: link ? ((link.get('series') as Series).get('name') as string) : undefined,
    seriesIndex: (link?.get('position') as string) ?? undefined
  })
  const written: string[] = []
  const folders = new Set(editions.flatMap((e) => ((e.get('holdings') as Holding[]) ?? []).filter((h) => h.get('kind') === 'local' && h.get('folder')).map((h) => h.get('folder') as string)))
  for (const folder of folders) {
    // A folder shared by several books (a comic series folder) gets no single-book sidecar.
    if (!existsSync(folder) || (await Holding.count({ where: { folder } })) > 1) continue
    const file = path.join(folder, 'metadata.opf')
    writeFileSync(file, xml, 'utf8')
    written.push(file)
  }
  return written
}
