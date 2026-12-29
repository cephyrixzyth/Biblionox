import path from 'node:path'
import { probe } from '../acquisition/media.js'
import { archiveComicInfo } from '../comics/archive-peek.js'
import { parseComicInfo } from '../comics/comicinfo.js'
import { parseOpf } from '../importers/opf.js'
import type { ContributorRole } from '../model/index.js'
import { cleanDdc, cleanLcc } from './classification.js'
import { TAGGED_AUDIO } from './media-types.js'
import { mobiDetails } from './mobi.js'
import { peopleIn } from './names.js'
import { withPdf } from './pdf.js'
import { officeDetails } from '../documents/office.js'
import { peekZip } from './zip-read.js'

/** What a book file says about itself: an EPUB's package document, a comic's ComicInfo.xml, an audiobook's tags. */
export interface FileDetails {
  title?: string
  authors?: string[]
  series?: string
  position?: string
  isbn?: string
  asin?: string
  narrators?: string[]
  description?: string
  publisher?: string
  language?: string
  publishedDate?: string
  subjects?: string[]
  genres?: string[]
  /** People other than the authors: a comic's artists, colourists and so on. */
  credits?: { name: string; role: ContributorRole }[]
  rightToLeft?: boolean
  /** Its Dewey and Library of Congress numbers. */
  ddc?: string
  lcc?: string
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
    narrators: d.narrators?.slice(0, MAX.tags).map((a) => a.slice(0, MAX.name).trim()),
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
      ddc: cleanDdc(d.identifiers.ddc ?? d.identifiers.dewey),
      lcc: cleanLcc(d.identifiers.lcc),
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
  const xml = peekZip(file, (zip) => {
    // The one at the top of the archive is the comic's own; one in a folder may belong to an extra.
    const name = zip.names.filter((n) => /(^|\/)comicinfo\.xml$/i.test(n)).sort((a, b) => a.split('/').length - b.split('/').length)[0]
    return name ? (zip.read(name)?.toString('utf8') ?? null) : null
  })
  return xml ? fromComicInfo(xml) : null
}

function fromComicInfo(xml: string): FileDetails | null {
  const info = parseComicInfo(xml)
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
}

/** "eng" and "en" are the same language; files use either. Anything that isn't a language code is dropped. */
const languageOf = (s: string | undefined) => {
  const code = real(s)
  if (!code || !/^[a-z]{2,3}([-_][a-z0-9]{2,8})*$/i.test(code) || /^(und|mul|zxx|mis)$/i.test(code)) return undefined
  try {
    return Intl.getCanonicalLocales(code.replace(/_/g, '-'))[0]
  } catch {
    return undefined
  }
}

/** People as one or more tags name them. */
const people = (tags: (string | undefined)[]) => [...new Set(tags.flatMap((t) => (real(t) ? peopleIn(t!) : [])).map((n) => real(n)).filter((n): n is string => !!n))]

function fromMobi(file: string): FileDetails | null {
  const d = mobiDetails(file)
  if (!d) return null
  return compact<FileDetails>({
    title: real(d.title),
    authors: people(d.authors),
    isbn: isbnOf(d.isbn),
    asin: asinOf(d.asin),
    description: real(d.description),
    publisher: real(d.publisher),
    language: languageOf(d.language),
    publishedDate: dateOf(d.publishedDate),
    subjects: [...new Set(d.subjects.flatMap((s) => list(s)))]
  })
}

const asinOf = (s: string | undefined) => (/^[A-Z0-9]{10}$/.test(s?.trim() ?? '') ? s!.trim() : undefined)

/** Titles programs give a PDF on their own: a file name, a path, "Microsoft Word - draft", "Layout 1". */
const NOT_A_TITLE = /\.(docx?|rtf|odt|indd|qxd|pdf|tex|dvi|pages|html?|txt|tiff?|jpe?g)\b|[\\/]|^(microsoft|adobe|powerpoint|slide|layout|document|scan|print)\b.{0,12}$|^microsoft |^[\d\s._-]+$|_/i

/**
 * A PDF's own title and author. Often nobody set them on purpose, so they count only when both
 * are there and the title reads like one; otherwise the file's name is the better guess.
 */
async function fromPdf(file: string): Promise<FileDetails | null> {
  const found = await withPdf(file, async (doc) => {
    const { info, metadata } = await doc.getMetadata()
    const said = (info ?? {}) as Record<string, unknown>
    const pick = (key: string, xmp: string) => {
      const extra = metadata?.get(xmp) as unknown
      const value = Array.isArray(extra) ? extra.join('; ') : (extra ?? said[key])
      return typeof value === 'string' ? real(value) : undefined
    }
    return { title: pick('Title', 'dc:title'), author: pick('Author', 'dc:creator'), publisher: pick('', 'dc:publisher'), isbn: pick('', 'prism:isbn') ?? pick('', 'pdfx:isbn') }
  })
  const authors = people([found?.author])
  if (!found?.title || !authors.length || NOT_A_TITLE.test(found.title)) return null
  return compact<FileDetails>({ title: found.title, authors, publisher: found.publisher, isbn: isbnOf(found.isbn) })
}

/** A Word or OpenDocument file's own title and writer, under the same rule as a PDF's. */
function fromOffice(file: string, properties: string): FileDetails | null {
  const core = peekZip(file, (z) => z.read(properties))
  const found = core && officeDetails(core)
  const title = real(found?.title)
  const authors = people([found?.author])
  return title && authors.length && !NOT_A_TITLE.test(title) ? { title, authors } : null
}

/** What an album is called apart from which copy or disc of it this is. */
const bookName = (s: string | undefined) =>
  real(s)
    ?.replace(/\s*[([](?:un)?abridged[)\]]/gi, '')
    .replace(/[\s,:-]*[([]?\b(?:disc|disk|cd)\s*\d+(?:\s*of\s*\d+)?[)\]]?\s*$/i, '')
    .trim() || undefined

/** Genres that only say a file is an audiobook. */
const JUST_AUDIO = /^(audio ?books?|spoken( word)?|speech|podcast|other|general|unknown)$/i

/**
 * The book's details from the tags of its audio files. In tags the album is the book and the
 * title is the track, so with more than one file only the album counts, and only when the first
 * and last file agree on it: a folder of unrelated recordings is not one book.
 */
async function fromAudio(files: string[]): Promise<FileDetails | null> {
  const first = (await probe(files[0]))?.tags
  if (!first) return null
  if (files.length > 1) {
    const last = (await probe(files.at(-1)!))?.tags ?? {}
    if (bookName(first.album) !== bookName(last.album)) return null
  }
  const tag = (...names: string[]) => names.map((n) => real(first[n])).find(Boolean)
  const title = bookName(first.album) ?? (files.length === 1 ? bookName(first.title) : undefined)
  const authors = people([tag('album_artist', 'albumartist', 'author', 'artist')])
  const narrators = people([tag('narrator', 'narratedby', 'composer')]).filter((n) => !authors.includes(n))
  // "Saltmarsh #2" is how grouping carries a series when there is no tag for it.
  const grouped = /^(.+?)\s*(?:#|,?\s+book\s+)(\d+(?:\.\d+)?)$/i.exec(tag('grouping') ?? '')
  const series = tag('series', 'mvnm', 'movementname') ?? grouped?.[1]
  const position = series && series !== grouped?.[1] ? tag('series-part', 'series_part', 'series-position', 'mvin', 'movement') : grouped?.[2]
  return compact<FileDetails>({
    title: title && /^(track|chapter|part)?\s*\d+$/i.test(title) ? undefined : title,
    authors,
    narrators,
    series: series === title ? undefined : series,
    position: series && series !== title ? (number(position?.split('/')[0]) ?? grouped?.[2]) : undefined,
    isbn: isbnOf(tag('isbn')),
    asin: asinOf(tag('asin', 'audible_asin')),
    // A comment is as often a ripper's name as a blurb; only a long one is taken for the latter.
    description: tag('description', 'synopsis') ?? ((tag('comment')?.length ?? 0) > 80 ? tag('comment') : undefined),
    publisher: tag('publisher', 'label'),
    language: languageOf(tag('language', 'lang')),
    publishedDate: dateOf(tag('date', 'year', 'tyer')),
    genres: list(tag('genre')).filter((g) => !JUST_AUDIO.test(g))
  })
}

/** Whether a file is of a kind that carries details the scan can read. */
export const hasFileDetails = (file: string) => {
  const ext = path.extname(file).slice(1).toLowerCase()
  return ['epub', 'cbz', 'cbr', 'cb7', 'cbt', 'pdf', 'mobi', 'azw3', 'docx', 'odt'].includes(ext) || TAGGED_AUDIO.has(ext)
}

/** Whether the scan can look inside a book: one file of a kind it knows, or the tracks of an audiobook. */
export const groupHasDetails = (files: string[]) => (files.length === 1 ? hasFileDetails(files[0]) : files.length > 1 && files.every((f) => TAGGED_AUDIO.has(path.extname(f).slice(1).toLowerCase())))

/**
 * The details inside a book's file or files, or null when there are none or they can't be read.
 * EPUB (Kobo's .kepub.epub included), PDF, Kindle files, comics and audiobooks are read.
 */
export async function readFileDetails(files: string | string[]): Promise<FileDetails | null> {
  const [file] = [files].flat()
  const ext = path.extname(file).slice(1).toLowerCase()
  const read = async () => {
    if (ext === 'epub') return fromEpub(file)
    if (ext === 'cbz') return fromCbz(file)
    if (ext === 'pdf') return fromPdf(file)
    if (ext === 'mobi' || ext === 'azw3') return fromMobi(file)
    if (ext === 'docx' || ext === 'odt') return fromOffice(file, ext === 'docx' ? 'docProps/core.xml' : 'meta.xml')
    if (TAGGED_AUDIO.has(ext)) return fromAudio([files].flat())
    const xml = ['cbr', 'cb7', 'cbt'].includes(ext) ? await archiveComicInfo(file) : null
    return xml ? fromComicInfo(xml) : null
  }
  const found = await read()
  const details = found && fitted(found)
  return details && Object.keys(details).length ? details : null
}

/** A name guess with the file's own details laid over it; what a sidecar gave is kept. */
export function overlayDetails<T extends { title: string; authors: string[]; series?: string; position?: string; isbn?: string; description?: string; publisher?: string; language?: string; narrator?: string; from: 'sidecar' | 'filename' }>(
  guess: T,
  details: FileDetails | null
): T {
  if (!details) return guess
  const narrator = guess.narrator ?? (details.narrators?.join('; ') || undefined)
  if (guess.from === 'sidecar') {
    // A sidecar is the newer word on a book (calibre rewrites it on every edit), so the file only fills its gaps.
    return {
      ...guess,
      narrator,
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
    narrator,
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
