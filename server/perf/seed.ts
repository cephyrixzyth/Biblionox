import { randomUUID } from 'node:crypto'
import type { QueryInterface, Sequelize } from 'sequelize'

/** Sizes of a generated library. Defaults to the 50,000-book library the launch milestone is measured on. */
export interface ScaleOptions {
  works: number
  /** Share of works that are audiobooks, comics and printed books; the rest are ebooks. */
  audio?: number
  comics?: number
  physical?: number
  /** Share of ebooks that also have an audiobook edition. */
  bothFormats?: number
  tracksPerAudiobook?: number
}

export interface Scale {
  libraries: { books: string; audio: string; comics: string }
  workIds: string[]
  audioHoldingIds: string[]
  ebookHoldingIds: string[]
  counts: Record<string, number>
}

const WORDS = 'night lantern harbor keeper river glass winter orchard letters salt garden clock tide paper ember silver crow meadow bridge island stone house of the a and in under north last first quiet long'.split(' ')
const NAMES = 'Ada Ben Cleo Dara Eli Fern Gus Hana Ivo Juno Kai Lena Milo Nia Otto Pia Quinn Rhea Sami Tova Uma Vik Wren Xena Yara Zed'.split(' ')
const SURNAMES = 'Abbott Brook Carver Dunmore Ellery Frost Garnet Hale Ives Jarrow Keene Lowell Marsh North Oakes Pryce Quill Reeve Stone Thorne Upton Vance Wilde Yates'.split(' ')

/** A fixed pseudo-random sequence, so every run builds the same library. */
function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

async function insert(qi: QueryInterface, table: string, rows: Record<string, unknown>[], dialect: string) {
  if (!rows.length) return
  // MSSQL allows at most 2,100 parameters in one statement.
  const cols = Object.keys(rows[0]).length
  const size = dialect === 'mssql' ? Math.max(1, Math.floor(2000 / cols)) : 1000
  for (let i = 0; i < rows.length; i += size) await qi.bulkInsert(table, rows.slice(i, i + size))
}

export async function seedLibrary(sequelize: Sequelize, opts: ScaleOptions): Promise<Scale> {
  const qi = sequelize.getQueryInterface()
  const dialect = sequelize.getDialect()
  const rand = rng(42)
  const pick = <T>(a: T[]) => a[Math.floor(rand() * a.length)]
  const now = new Date()
  const stamp = (i: number) => {
    const d = new Date(now.getTime() - i * 60_000)
    return { createdAt: d, updatedAt: d }
  }
  const audioShare = opts.audio ?? 0.3
  const comicShare = opts.comics ?? 0.1
  const physicalShare = opts.physical ?? 0.05
  const both = opts.bothFormats ?? 0.1
  const tracks = opts.tracksPerAudiobook ?? 8

  const libraries = { books: randomUUID(), audio: randomUUID(), comics: randomUUID() }
  await insert(
    qi,
    'libraries',
    [
      { id: libraries.books, name: 'Books', type: 'books', folders: JSON.stringify(['/library/books']), settings: '{}', ...stamp(0) },
      { id: libraries.audio, name: 'Audiobooks', type: 'audiobooks', folders: JSON.stringify(['/library/audiobooks']), settings: '{}', ...stamp(0) },
      { id: libraries.comics, name: 'Comics', type: 'comics', folders: JSON.stringify(['/library/comics']), settings: '{}', ...stamp(0) }
    ],
    dialect
  )

  const contributors = Array.from({ length: Math.max(10, Math.round(opts.works / 4)) }, (_, i) => {
    const name = `${pick(NAMES)} ${pick(SURNAMES)} ${i}`
    return { id: randomUUID(), name, sortName: name.split(' ').reverse().join(', '), ...stamp(i) }
  })
  const series = Array.from({ length: Math.max(5, Math.round(opts.works / 12)) }, (_, i) => ({
    id: randomUUID(),
    name: `${pick(WORDS)} ${pick(WORDS)} saga ${i}`,
    kind: 'series',
    monitored: false,
    excluded: false,
    ...stamp(i)
  }))
  await insert(qi, 'contributors', contributors, dialect)
  await insert(qi, 'series', series, dialect)

  const works: Record<string, unknown>[] = []
  const workContributors: Record<string, unknown>[] = []
  const workSeries: Record<string, unknown>[] = []
  const editions: Record<string, unknown>[] = []
  const editionContributors: Record<string, unknown>[] = []
  const holdings: Record<string, unknown>[] = []
  const files: Record<string, unknown>[] = []
  const audioHoldingIds: string[] = []
  const ebookHoldingIds: string[] = []
  const tags: Record<string, unknown>[] = []
  let fileNo = 0
  const addFile = (holdingId: string, p: string, mime: string, extra: Record<string, unknown> = {}) => {
    fileNo++
    files.push({ id: randomUUID(), holdingId, path: p, pathHash: `${fileNo}`.padStart(64, '0'), size: 1_000_000, mime, ...extra, ...stamp(fileNo) })
  }
  const addEdition = (workId: string, format: string, i: number) => {
    const editionId = randomUUID()
    const holdingId = randomUUID()
    editions.push({ id: editionId, workId, format, language: 'en', publisher: 'Night Press', releaseDate: `${1900 + (i % 120)}-01-01`, isbn: format === 'audiobook' ? null : `978${String(i).padStart(10, '0')}`, abridged: false, monitored: false, excluded: false, durationSec: format === 'audiobook' ? tracks * 1800 : null, ...stamp(i) })
    if (format === 'physical') {
      holdings.push({ id: holdingId, editionId, libraryId: null, kind: 'physical', room: 'Study', shelf: `Shelf ${i % 40}`, ...stamp(i) })
      return holdingId
    }
    const libraryId = format === 'audiobook' ? libraries.audio : format === 'comic' ? libraries.comics : libraries.books
    const folder = `/library/${format}/${workId}`
    holdings.push({ id: holdingId, editionId, libraryId, kind: 'local', folder, ...stamp(i) })
    if (format === 'audiobook') {
      audioHoldingIds.push(holdingId)
      editionContributors.push({ id: randomUUID(), editionId, contributorId: pick(contributors).id, role: 'narrator', position: 0 })
      for (let t = 0; t < tracks; t++) addFile(holdingId, `${folder}/${String(t + 1).padStart(2, '0')}.m4b`, 'audio/mp4', { trackIndex: t, durationSec: 1800, chapters: JSON.stringify([{ title: `Chapter ${t + 1}`, start: 0, end: 1800 }]) })
    } else if (format === 'comic') {
      addFile(holdingId, `${folder}/issue.cbz`, 'application/vnd.comicbook+zip')
    } else {
      ebookHoldingIds.push(holdingId)
      addFile(holdingId, `${folder}/book.epub`, 'application/epub+zip')
    }
    return holdingId
  }

  for (let i = 0; i < opts.works; i++) {
    const id = randomUUID()
    const title = `${pick(WORDS)} ${pick(WORDS)} ${pick(WORDS)} ${i}`
    works.push({ id, title: title[0].toUpperCase() + title.slice(1), sortTitle: title, description: 'A generated book for timing tests.', language: 'en', missingChecks: 0, monitored: false, excluded: false, ...stamp(i) })
    workContributors.push({ id: randomUUID(), workId: id, contributorId: pick(contributors).id, role: 'author', position: 0 })
    if (rand() < 0.6) workSeries.push({ id: randomUUID(), workId: id, seriesId: pick(series).id, position: String(1 + (i % 12)) })
    // A few genres on a great many books, and plenty of narrower subjects. Counted from the book's
    // number rather than drawn, so the rest of the library comes out as it always did.
    for (const tag of new Set([`genre ${i % 8}`, `subject ${(i * 7) % 300}`, `subject ${(i * 13) % 1700}`, `subject ${(i * 31) % 4000}`])) tags.push({ id: randomUUID(), workId: id, tag, createdAt: now })
    const r = rand()
    const format = r < audioShare ? 'audiobook' : r < audioShare + comicShare ? 'comic' : r < audioShare + comicShare + physicalShare ? 'physical' : 'ebook'
    addEdition(id, format, i)
    if (format === 'ebook' && rand() < both) addEdition(id, 'audiobook', i)
  }
  await insert(qi, 'works', works, dialect)
  await insert(qi, 'work_contributors', workContributors, dialect)
  await insert(qi, 'work_series', workSeries, dialect)
  await insert(qi, 'work_tags', tags, dialect)
  await insert(qi, 'editions', editions, dialect)
  await insert(qi, 'edition_contributors', editionContributors, dialect)
  await insert(qi, 'holdings', holdings, dialect)
  await insert(qi, 'files', files, dialect)

  return {
    libraries,
    workIds: works.map((w) => w.id as string),
    audioHoldingIds,
    ebookHoldingIds,
    counts: { works: works.length, editions: editions.length, holdings: holdings.length, files: files.length, contributors: contributors.length, series: series.length }
  }
}

/** Reading history for one user: a few hundred books started, some finished. */
export async function seedProgress(sequelize: Sequelize, userId: string, holdingIds: string[], count = 400) {
  const rows: Record<string, unknown>[] = []
  const now = Date.now()
  for (let i = 0; i < Math.min(count, holdingIds.length); i++) {
    const holdingId = holdingIds[(i * 97) % holdingIds.length]
    for (let k = 0; k < 5; k++) rows.push({ id: randomUUID(), userId, holdingId, fraction: (k + 1) / 10, positionSec: k * 60, finished: i % 7 === 0 && k === 4, device: 'perf', at: new Date(now - (i * 5 + (4 - k)) * 60_000) })
  }
  await insert(sequelize.getQueryInterface(), 'progress_events', rows, sequelize.getDialect())
}
