import path from 'node:path'
import { parseComicInfo } from '../comics/comicinfo.js'
import { parseOpf } from '../importers/opf.js'
import type { ContributorRole } from '../model/index.js'
import { peekZip } from './zip-read.js'

/** What a book file says about itself: an EPUB's package document or a comic's ComicInfo.xml. */
export interface FileDetails {
  title?: string
  authors?: string[]
  series?: string
  position?: string
  isbn?: string
  description?: string
  publisher?: string
  language?: string
  publishedDate?: string
  subjects?: string[]
  genres?: string[]
  /** People other than the authors: a comic's artists, colourists and so on. */
  credits?: { name: string; role: ContributorRole }[]
  rightToLeft?: boolean
}

// Converters fill empty fields with these.
const PLACEHOLDER = /^(unknown|unknown author|unknown title|untitled|n\/?a|none|null|-+)$/i
const real = (s: string | undefined): string | undefined => {
  const t = s?.replace(/\s+/g, ' ').trim()
  return t && !PLACEHOLDER.test(t) ? t : undefined
}
// As long as the library keeps them. A file can hold anything, and one runaway field must not keep the book out.
const MAX = { title: 500, name: 255, position: 20, language: 35, description: 20_000, tags: 100 }
const upTo = (s: string | undefined, max: number) => s?.slice(0, max).trim() || undefined
/** The same details, each no longer than the library can store. */
const fitted = (d: FileDetails): FileDetails =>
  compact<FileDetails>({
    ...d,
    title: upTo(d.title, MAX.title),
    authors: d.authors?.slice(0, MAX.tags).map((a) => a.slice(0, MAX.name).trim()),
    series: upTo(d.series, MAX.name),
    position: upTo(d.position, MAX.position),
    description: upTo(d.description, MAX.description),
    publisher: upTo(d.publisher, MAX.name),
    language: upTo(d.language, MAX.language),
    subjects: d.subjects?.slice(0, MAX.tags).map((s) => s.slice(0, MAX.name).trim()),
    genres: d.genres?.slice(0, MAX.tags).map((s) => s.slice(0, MAX.name).trim()),
    credits: d.credits?.slice(0, MAX.tags).map((c) => ({ ...c, name: c.name.slice(0, MAX.name).trim() }))
  })
const list = (s: string | undefined): string[] => [...new Set((s ?? '').split(/[,;]/).map((x) => real(x)).filter((x): x is string => !!x))]
/** "3.0" is how calibre writes book 3. */
const number = (s: string | undefined) => real(s)?.replace(/^0+(?=\d)/, '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
const isbnOf = (s: string | undefined) => {
  const digits = (s ?? '').replace(/[\s-]/g, '').toUpperCase()
  return /^(\d{13}|\d{9}[\dX])$/.test(digits) ? digits : undefined
}
const dateOf = (s: string | undefined) => {
  const m = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/.exec(s?.trim() ?? '')
  // Year 0101 is calibre's "no date".
  if (!m || Number(m[1]) < 1000) return undefined
  return [m[1], m[2], m[2] ? m[3] : undefined].filter(Boolean).join('-')
}
const compact = <T extends object>(o: T): T => {
  for (const [k, v] of Object.entries(o)) if (v === undefined || (Array.isArray(v) && !v.length)) delete (o as Record<string, unknown>)[k]
  return o
}

function fromEpub(file: string): FileDetails | null {
  return peekZip(file, (zip) => {
    const container = zip.read('META-INF/container.xml')?.toString('utf8') ?? ''
    const named = /full-path\s*=\s*["']([^"']+)["']/.exec(container)?.[1]
    const name = named && zip.names.includes(named) ? named : zip.names.find((n) => n.toLowerCase().endsWith('.opf'))
    const xml = name ? zip.read(name) : null
    if (!xml) return null
    let d
    try {
      d = parseOpf(xml.toString('utf8'))
    } catch {
      return null
    }
    const language = real(d.language)
    return compact<FileDetails>({
      title: real(d.title),
      authors: d.authors.map((a) => real(a)).filter((a): a is string => !!a),
      series: real(d.series),
      position: d.series ? number(d.seriesIndex) : undefined,
      isbn: isbnOf(d.identifiers.isbn),
      description: real(d.description),
      publisher: real(d.publisher),
      language: language && language.toLowerCase() !== 'und' ? language : undefined,
      publishedDate: dateOf(d.date),
      subjects: d.subjects.map((s) => real(s)).filter((s): s is string => !!s)
    })
  })
}

const COMIC_ROLES: [keyof NonNullable<ReturnType<typeof parseComicInfo>>, ContributorRole][] = [
  ['Penciller', 'artist'],
  ['Inker', 'artist'],
  ['CoverArtist', 'artist'],
  ['Colorist', 'colorist'],
  ['Letterer', 'letterer'],
  ['Editor', 'editor'],
  ['Translator', 'translator']
]

function fromCbz(file: string): FileDetails | null {
  return peekZip(file, (zip) => {
    // The one at the top of the archive is the comic's own; one in a folder may belong to an extra.
    const name = zip.names.filter((n) => /(^|\/)comicinfo\.xml$/i.test(n)).sort((a, b) => a.split('/').length - b.split('/').length)[0]
    const xml = name ? zip.read(name) : null
    const info = xml ? parseComicInfo(xml.toString('utf8')) : null
    if (!info) return null
    const series = real(info.Series)
    const position = number(info.Number)
    const credits: { name: string; role: ContributorRole }[] = []
    for (const [field, role] of COMIC_ROLES) {
      for (const person of list(info[field] as string | undefined)) if (!credits.some((c) => c.name === person && c.role === role)) credits.push({ name: person, role })
    }
    const pad = (n: number | undefined) => (n && n > 0 ? String(n).padStart(2, '0') : undefined)
    return compact<FileDetails>({
      // An issue with no title of its own goes by its series and number.
      title: real(info.Title) ?? (series ? (position ? `${series} #${position}` : series) : undefined),
      authors: list(info.Writer),
      series,
      position: series ? position : undefined,
      description: real(info.Summary),
      publisher: real(info.Publisher),
      language: real(info.LanguageISO),
      publishedDate: info.Year ? dateOf([String(info.Year).padStart(4, '0'), pad(info.Month), info.Month ? pad(info.Day) : undefined].filter(Boolean).join('-')) : undefined,
      genres: list(info.Genre),
      subjects: list(info.Tags),
      credits,
      rightToLeft: info.Manga === 'YesAndRightToLeft' ? true : undefined
    })
  })
}

/** Whether a file is of a kind that carries details the scan can read. */
export const hasFileDetails = (file: string) => ['.epub', '.cbz'].includes(path.extname(file).toLowerCase())

/**
 * The details inside a book file, or null when it has none or can't be read. EPUB (Kobo's
 * .kepub.epub included) and CBZ are read; other formats give null.
 */
export function readFileDetails(file: string): FileDetails | null {
  const ext = path.extname(file).toLowerCase()
  const found = ext === '.epub' ? fromEpub(file) : ext === '.cbz' ? fromCbz(file) : null
  const details = found && fitted(found)
  return details && Object.keys(details).length ? details : null
}

/** A name guess with the file's own details laid over it; what a sidecar gave is kept. */
export function overlayDetails<T extends { title: string; authors: string[]; series?: string; position?: string; isbn?: string; description?: string; publisher?: string; language?: string; from: 'sidecar' | 'filename' }>(
  guess: T,
  details: FileDetails | null
): T {
  if (!details) return guess
  if (guess.from === 'sidecar') {
    // A sidecar is the newer word on a book (calibre rewrites it on every edit), so the file only fills its gaps.
    return {
      ...guess,
      authors: guess.authors.length ? guess.authors : (details.authors ?? []),
      series: guess.series ?? details.series,
      position: guess.series ? guess.position : details.position,
      isbn: guess.isbn ?? details.isbn,
      description: guess.description ?? details.description,
      publisher: guess.publisher ?? details.publisher,
      language: guess.language ?? details.language
    }
  }
  return {
    ...guess,
    title: details.title ?? guess.title,
    authors: details.authors?.length ? details.authors : guess.authors,
    series: details.series ?? guess.series,
    position: details.series ? details.position : guess.position,
    isbn: details.isbn ?? guess.isbn,
    description: details.description ?? guess.description,
    publisher: details.publisher ?? guess.publisher,
    language: details.language ?? guess.language
  }
}
