import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { link } from 'node:fs/promises'
import path from 'node:path'
import { copyIntoPlace } from '../library/place.js'
import { Op, type Sequelize } from 'sequelize'
import { DEFAULT_TEMPLATE, renderTemplate, safeSegment, type TemplateValues } from '../housekeeping/template.js'
import { addEdition } from '../library/catalog.js'
import {
  BookRequest,
  ClientConnection,
  Contributor,
  Download,
  Edition,
  EditionContributor,
  Holding,
  Library,
  LIBRARY_FORMATS,
  Setting,
  WantedItem,
  Work,
  type AcquireFormat,
  type LibraryType
} from '../model/index.js'
import type { MetadataCandidate } from '@biblionox/sdk'
import type { PluginHost } from '../plugins/host.js'
import { claimRequest } from './arrivals.js'
import { mapPath } from './connections.js'
import { orderHold } from './order.js'
import { magazineLibrary } from './magazines.js'
import { cleanUpClient, failDownload, notify } from './engine.js'
import { archivePageCount, needsConversion } from '../comics/archive.js'
import { offload } from '../jobs/offload.js'
import { decodeEdges, type epubMetadata, probe, tool, toM4b } from './media.js'
import { fileFromPack, packMatches, pickPackFile, type PackMatch } from './packs.js'
import { bookFit, FILE_TYPES, matchScore, type WantedBook } from './release.js'
import { chapterNames, narratorOf, orderTracks, trackFileNames, type Tags } from './tracks.js'
import { bookOf, loadWork, profileRules } from './wanted.js'
import { mimeOf } from '../library/media-types.js'
import { say } from '../i18n/index.js'

export const MP3_TO_M4B_SETTING = 'acquisition.mp3ToM4b'
export const M4B_BITRATE_SETTING = 'acquisition.m4bBitrate'


export interface Check {
  name: 'files' | 'title' | 'language' | 'runtime' | 'decode' | 'archive'
  ok: boolean | null
  detail: string
}

export interface ImportReport {
  checks: Check[]
  method?: 'hardlink' | 'copy' | 'converted'
  files?: string[]
  folder?: string
  /** Other wanted issues filed from the same pack. */
  pack?: number
}

const ext = (f: string) => path.extname(f).slice(1).toLowerCase()

function listFiles(root: string, depth = 0): string[] {
  const st = statSync(root)
  if (st.isFile()) return [root]
  if (depth > 6) return []
  return readdirSync(root, { withFileTypes: true })
    .filter((e) => !e.name.startsWith('.'))
    .flatMap((e) => listFiles(path.join(root, e.name), depth + 1))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
}

/** Picks the files that make up the book: the best ebook or comic file, or every track of the best audio type. */
export function pickFiles(all: string[], format: AcquireFormat, preferred: string[]): string[] {
  const media = all.filter((f) => FILE_TYPES[ext(f)] === format && !/(^|[\\/._ -])sample([\\/._ -]|$)/i.test(f))
  if (!media.length) return []
  const byRank = (e: string) => (preferred.indexOf(e) === -1 ? 99 : preferred.indexOf(e))
  const best = [...new Set(media.map(ext))].sort((a, b) => byRank(a) - byRank(b))[0]
  const ofBest = media.filter((f) => ext(f) === best)
  if (format === 'audiobook') return ofBest
  return [ofBest.sort((a, b) => statSync(b).size - statSync(a).size)[0]]
}

const baseLang = (l?: string) => l?.toLowerCase().split(/[-_]/)[0]

/** Runs the import checks. A failed check means the release is not the book, or is broken. */
/**
 * How long the audiobook should run: a known audiobook edition first, else the Audible catalogue
 * (by ASIN, or by title and author when it is a confident match). Null when nobody knows.
 */
export async function expectedRuntime(host: PluginHost | undefined, work: Work, book: WantedBook): Promise<{ sec: number; from: string } | null> {
  const editions = (work.get('editions') as Edition[]) ?? []
  const known = editions.filter((e) => e.get('format') === 'audiobook').map((e) => Number(e.get('durationSec') ?? 0)).find((d) => d > 0)
  if (known) return { sec: known, from: 'the audiobook edition' }
  if (!host || !(await host.providers('metadata-provider')).includes(CATALOGUE)) return null
  const asin = ((work.get('externalIds') as Record<string, string> | null) ?? {}).asin ?? editions.map((e) => ((e.get('externalIds') as Record<string, string> | null) ?? {}).asin).find(Boolean)
  try {
    const query = { title: book.title, author: book.authors[0], asin, kind: 'audiobook' as const }
    const found = await Promise.race([
      host.invoke<MetadataCandidate[]>(CATALOGUE, 'metadata-provider', 'search', [query]),
      new Promise<MetadataCandidate[]>((resolve) => setTimeout(() => resolve([]), 20_000).unref())
    ])
    const best = found
      .filter((c) => c.durationSec && ((asin && c.asin === asin) || (c.confidence ?? 0) >= 0.8))
      .sort((a, b) => Number(!!asin && b.asin === asin) - Number(!!asin && a.asin === asin) || (b.confidence ?? 0) - (a.confidence ?? 0))[0]
    return best?.durationSec ? { sec: best.durationSec, from: 'Audible' } : null
  } catch {
    return null
  }
}
const CATALOGUE = 'builtin.audible-catalog'

export async function runChecks(
  files: string[],
  format: AcquireFormat,
  book: WantedBook,
  languages: string[] | undefined,
  work: Work,
  sourceName: string,
  known?: { sec: number; from: string } | null
) {
  const checks: Check[] = []
  const durations = new Map<string, number>()
  const fileTags = new Map<string, Tags>()
  checks.push({ name: 'files', ok: files.length > 0, detail: files.length ? `${files.length} ${format} file${files.length === 1 ? '' : 's'}` : `No ${format} files in the download` })
  if (!files.length) return { checks, durations, fileTags }

  if (format === 'ebook' && ['epub', 'kepub'].includes(ext(files[0]))) {
    const opf = await offload<ReturnType<typeof epubMetadata>>('acquisition/media', 'epubMetadata', [files[0]])
    if (!opf) checks.push({ name: 'title', ok: false, detail: 'The EPUB could not be opened' })
    // The file of a magazine names itself any number of ways; its release said which issue it is.
    else if (!book.issue) {
      const named = [opf.title, ...(opf.authors ?? [])].filter(Boolean).join(' ')
      const score = named ? matchScore(named, book) : null
      checks.push(
        score === null
          ? { name: 'title', ok: null, detail: 'The EPUB names no title' }
          : { name: 'title', ok: score >= 0.6, detail: `The file says "${opf.title}"${opf.authors.length ? ` by ${opf.authors.join(', ')}` : ''}` }
      )
      const lang = baseLang(opf.language)
      if (lang && languages?.length) checks.push({ name: 'language', ok: languages.includes(lang), detail: `Language ${opf.language}` })
    }
  } else if (format === 'audiobook') {
    const probes = []
    for (const f of files) {
      const p = await probe(f)
      probes.push(p)
      if (p) fileTags.set(f, p.tags)
      if (p?.durationSec) durations.set(f, p.durationSec)
    }
    if (!tool('ffprobe')) checks.push({ name: 'runtime', ok: null, detail: 'Skipped: ffprobe is not installed' })
    else {
      const tags = probes[0]?.tags ?? {}
      const named = [tags.album || tags.title, tags.album_artist || tags.artist].filter(Boolean).join(' ')
      if (named) {
        const score = matchScore(named, book)
        // Track tags are messy; only a clear mismatch fails.
        checks.push({ name: 'title', ok: score >= 0.4 || matchScore(sourceName, book) >= 0.8, detail: `The tags say "${named}"` })
      }
      const total = [...durations.values()].reduce((a, b) => a + b, 0)
      const fallback = ((work.get('editions') as Edition[]) ?? []).map((e) => Number(e.get('durationSec') ?? 0)).find((d) => d > 0)
      const expected = known?.sec ?? fallback
      if (!total) checks.push({ name: 'runtime', ok: false, detail: 'No playable audio' })
      else if (expected) {
        // Within 10% (at least 10 minutes) passes. Far shorter is a sample, an abridgement or a
        // missing part; far longer is usually a different book or a bundle.
        const slack = Math.max(600, expected * 0.1)
        // A catalogue length may be another edition's, so only a clear sample or fragment (under
        // half) fails on it; other differences are shown for a person to judge.
        const fits = Math.abs(total - expected) <= slack
        const fromCatalogue = known?.from === 'Audible'
        checks.push({
          name: 'runtime',
          ok: fits ? true : fromCatalogue && total >= expected * 0.5 ? null : false,
          detail: `${Math.round(total / 60)} min; ${known?.from ?? 'the book'} says ${Math.round(expected / 60)} min`
        })
      } else checks.push({ name: 'runtime', ok: null, detail: `${Math.round(total / 60)} min (no known length to compare with)` })
    }
    if (!tool('ffmpeg')) checks.push({ name: 'decode', ok: null, detail: 'Skipped: ffmpeg is not installed' })
    else {
      let problem: string | null = null
      for (const f of files) if (!problem) problem = await decodeEdges(f)
      checks.push({ name: 'decode', ok: !problem, detail: problem ?? 'Start and end of every file decode cleanly' })
    }
  } else if (format === 'comic' && ext(files[0]) === 'cbz') {
    const images = await offload<number | null>('acquisition/media', 'cbzImageCount', [files[0]])
    checks.push({ name: 'archive', ok: !!images, detail: images === null ? 'The CBZ could not be opened' : `${images} pages` })
  } else if (format === 'comic' && needsConversion(files[0])) {
    const images = await archivePageCount(files[0])
    checks.push({ name: 'archive', ok: !!images, detail: images === null ? 'The archive could not be opened' : `${images} pages` })
  }
  if (!checks.some((c) => c.name === 'title')) {
    checks.push({ name: 'title', ok: bookFit(sourceName, book) >= 0.6 ? true : null, detail: `Release "${sourceName}"` })
  }
  return { checks, durations, fileTags }
}

const LIBRARY_PREFERENCE: Record<AcquireFormat, LibraryType[]> = { ebook: ['books'], audiobook: ['audiobooks', 'books'], comic: ['comics', 'manga'] }

export async function targetLibrary(libraryId: string | null, format: AcquireFormat, magazine = false) {
  // A magazine filed among books would lose its date and its publication.
  if (magazine) return (await magazineLibrary(libraryId)) ?? magazineLibrary()
  if (libraryId) {
    const lib = await Library.findByPk(libraryId)
    if (lib && LIBRARY_FORMATS[lib.get('type') as LibraryType].includes(format)) return lib
  }
  const all = await Library.findAll({ order: [['createdAt', 'ASC']] })
  for (const type of LIBRARY_PREFERENCE[format]) {
    const lib = all.find((l) => l.get('type') === type && ((l.get('folders') as string[]) ?? []).length)
    if (lib) return lib
  }
  return null
}

export interface EditionFacts {
  narrator?: string
  isbn?: string
  year?: string
}

/** What the files and the catalogue say about this edition of the book: narrator, ISBN and date. */
async function editionFacts(work: Work, format: AcquireFormat, files: string[], fileTags: Map<string, Tags>) {
  const editions = (work.get('editions') as Edition[]) ?? []
  const same = editions.filter((e) => e.get('format') === format)
  const tags = files.map((f) => fileTags.get(f) ?? {})
  const opf = format === 'ebook' && ['epub', 'kepub'].includes(ext(files[0])) ? await offload<ReturnType<typeof epubMetadata>>('acquisition/media', 'epubMetadata', [files[0]]) : null
  let narrator = format === 'audiobook' ? narratorOf(tags) : undefined
  if (!narrator && same.length) {
    const credit = await EditionContributor.findOne({ where: { editionId: same.map((e) => e.get('id') as string), role: 'narrator' }, include: [{ model: Contributor, as: 'contributor' }] })
    narrator = (credit?.get('contributor') as Contributor | undefined)?.get('name') as string | undefined
  }
  // Another format's ISBN is another book to a shop, so only this format's or the work's own counts.
  const isbn = [opf?.identifiers.isbn, ...same.map((e) => e.get('isbn') as string | null), (work.get('externalIds') as Record<string, string> | null)?.isbn]
    .map((v) => v?.replace(/[^0-9Xx]/g, ''))
    .find((v) => v && (v.length === 10 || v.length === 13))
  const date = [...same.map((e) => e.get('releaseDate') as string | null), opf?.date, tags[0]?.date, tags[0]?.year]
    .map((v) => /^(?:19|20)\d{2}(?:-\d{2}-\d{2})?/.exec(v ?? '')?.[0])
    .find(Boolean)
  return { narrator, isbn, date }
}

export function templateValues(book: WantedBook, work: Work, format: AcquireFormat, facts: EditionFacts = {}): TemplateValues {
  return {
    author: book.authors[0],
    authors: book.authors.join(', '),
    title: book.title,
    subtitle: (work.get('subtitle') as string) ?? undefined,
    series: book.series,
    position: book.position,
    year: book.year ? String(book.year) : facts.year,
    narrator: facts.narrator,
    isbn: facts.isbn,
    format
  }
}

/** The name the periodicals scan reads the same issue back from. */
const issueFileName = (issue: NonNullable<WantedBook['issue']>) => `${issue.date}${issue.label ? ` Issue ${safeSegment(issue.label)}` : ''}`

/** A free name: "Title.epub", then "Title (2).epub" and so on. */
export function freeName(dir: string, name: string) {
  const parsed = path.parse(name)
  let candidate = path.join(dir, name)
  for (let n = 2; existsSync(candidate); n++) candidate = path.join(dir, `${parsed.name} (${n})${parsed.ext}`)
  return candidate
}

/** Hard links keep a torrent seeding from the same data; across drives it falls back to a copy. */
async function place(from: string, to: string): Promise<'hardlink' | 'copy'> {
  try {
    await link(from, to)
    return 'hardlink'
  } catch {
    // Copied without holding up the server; the book only takes its name once the copy is whole.
    await copyIntoPlace(from, to)
    return 'copy'
  }
}

const setting = async (key: string, fallback: string) => ((await Setting.findByPk(key))?.get('value') as string) ?? fallback

/**
 * Imports a finished download: checks it, files it into the library by the naming template
 * (hard-linked, so seeding continues), and records the new copy. A failed check blocklists the
 * release and makes the book wanted again; the result says so the caller can search again.
 */
export async function importDownload(sequelize: Sequelize, host: PluginHost | undefined, downloadId: string, seeding = false): Promise<{ imported: boolean; research?: string | null }> {
  // Two import jobs for one download (a poll that overlaps a retry) would file the book twice.
  // "importing" alone can't tell them apart, because a run cut short by a restart leaves it too.
  if (importingNow.has(downloadId)) return { imported: false }
  importingNow.add(downloadId)
  try {
    return await importClaimed(sequelize, host, downloadId, seeding)
  } finally {
    importingNow.delete(downloadId)
  }
}

const importingNow = new Set<string>()

async function importClaimed(sequelize: Sequelize, host: PluginHost | undefined, downloadId: string, seeding: boolean): Promise<{ imported: boolean; research?: string | null }> {
  const download = await Download.findByPk(downloadId)
  if (!download) throw new Error('Download not found')
  if (!['completed', 'importing'].includes(download.get('status') as string)) return { imported: false }
  download.set('status', 'importing')
  await download.save()
  const format = download.get('format') as AcquireFormat
  const work = await loadWork(download.get('workId') as string)
  if (!work) {
    await failDownload(download, 'The book was removed from the library', { blocklist: false })
    return { imported: false }
  }
  const book = bookOf(work)
  const wanted = download.get('wantedId') ? await WantedItem.findByPk(download.get('wantedId') as string) : null
  const { rules } = await profileRules(wanted?.get('profileId') as string | null, format)
  const client = await ClientConnection.findByPk(download.get('clientId') as string)
  const source = mapPath(String(download.get('outputPath') ?? ''), client?.get('remotePath') as string | null, client?.get('localPath') as string | null)
  if (!source || !existsSync(source)) {
    // Usually a missing path mapping: not the release's fault, so it isn't blocklisted.
    await failDownload(download, `The finished files are not at ${source || '(no path)'}. Check the download client's folder mapping.`, { blocklist: false })
    return { imported: false }
  }

  const all = listFiles(source)
  let files = pickFiles(all, format, rules.formats)
  // A pack of issues: file the one this download was for, and match the rest to wanted issues.
  let extras: PackMatch[] = []
  if (format === 'comic') {
    const comics = all.filter((f) => FILE_TYPES[ext(f)] === 'comic' && rules.formats.includes(ext(f)))
    if (comics.length > 1) {
      const chosen = await pickPackFile(comics, book.position)
      if (chosen) files = [chosen]
      extras = await packMatches(work, comics.filter((f) => f !== files[0]))
    }
  }
  const known = format === 'audiobook' ? await expectedRuntime(host, work, book) : null
  const { checks, durations, fileTags } = await runChecks(files, format, book, rules.languages, work, download.get('title') as string, known)
  const report: ImportReport = { checks }
  const failed = checks.find((c) => c.ok === false)
  if (failed) {
    download.set('report', report)
    const research = await failDownload(download, `Import check failed: ${failed.detail}`)
    return { imported: false, research }
  }

  const library = await targetLibrary(wanted?.get('libraryId') as string | null, format, !!book.issue)
  const root = library ? ((library.get('folders') as string[]) ?? [])[0] : null
  if (!library || !root) {
    download.set('report', report)
    await failDownload(download, `No ${format} library with a folder to file this into`, { blocklist: false })
    return { imported: false }
  }
  if (format === 'audiobook') files = orderTracks(statSync(source).isDirectory() ? source : path.dirname(source), files, fileTags)
  const facts: { narrator?: string; isbn?: string; date?: string } = book.issue ? { date: book.issue.date } : await editionFacts(work, format, files, fileTags)
  const template = ((library.get('settings') as { template?: string })?.template || DEFAULT_TEMPLATE).trim()
  const folder = book.issue
    ? path.join(root, safeSegment(book.issue.publication) || 'Magazine')
    : path.join(root, ...renderTemplate(template, templateValues(book, work, format, { ...facts, year: facts.date?.slice(0, 4) })))
  mkdirSync(folder, { recursive: true })

  const placed: { path: string; size: number; durationSec?: number; trackIndex?: number }[] = []
  const convert = format === 'audiobook' && files.every((f) => ext(f) === 'mp3') && (await setting(MP3_TO_M4B_SETTING, 'false')) === 'true' && !!tool('ffmpeg')
  if (convert) {
    const out = freeName(folder, `${safeSegment(book.title) || 'Audiobook'}.m4b`)
    await toM4b({
      files,
      out,
      title: book.title,
      authors: book.authors,
      narrator: facts.narrator,
      year: book.year ? String(book.year) : facts.date?.slice(0, 4),
      chapters: chapterNames(files, fileTags, book.title).map((title, i) => ({ title, durationSec: durations.get(files[i]) ?? 0 })),
      bitrate: await setting(M4B_BITRATE_SETTING, '64k')
    })
    placed.push({ path: out, size: statSync(out).size, durationSec: (await probe(out))?.durationSec })
    report.method = 'converted'
  } else {
    let method: 'hardlink' | 'copy' = 'hardlink'
    const names = trackFileNames(files)
    for (const [i, f] of files.entries()) {
      // Single-file books take the title as their name; audio tracks keep theirs.
      const name = files.length === 1 ? `${book.issue ? issueFileName(book.issue) : safeSegment(book.title) || 'Book'}.${ext(f)}` : names[i]
      const to = freeName(folder, name)
      if ((await place(f, to)) === 'copy') method = 'copy'
      placed.push({ path: to, size: statSync(to).size, durationSec: durations.get(f), trackIndex: files.length > 1 ? i + 1 : undefined })
    }
    report.method = method
  }
  // The folder is the publication's name to a scan, unless the name had to change to be a folder.
  if (book.issue && path.basename(folder) !== book.issue.publication) {
    writeFileSync(placed[0].path.replace(/\.[^.]+$/, '.issue.json'), JSON.stringify({ publication: book.issue.publication }))
  }
  report.files = placed.map((p) => p.path)
  report.folder = folder

  const total = placed.reduce((n, p) => n + (p.durationSec ?? 0), 0)
  const edition = await addEdition(sequelize, work.get('id') as string, {
    format,
    durationSec: format === 'audiobook' && total ? total : undefined,
    // Kept on the edition, so a later rename by the same template lands in the same place.
    isbn: facts.isbn,
    releaseDate: facts.date,
    contributors: facts.narrator ? [{ name: facts.narrator, role: 'narrator' }] : [],
    holdings: [{ kind: 'local', libraryId: library.get('id') as string, folder, files: placed.map((p) => ({ ...p, mime: mimeOf(p.path), mtime: new Date() })) }]
  })
  const holding = (await Holding.findOne({ where: { editionId: edition.get('id') } }))!

  download.set({ status: 'imported', progress: 1, report, holdingId: holding.get('id'), error: null })
  await download.save()
  if (wanted) {
    wanted.set({ status: 'imported', failures: 0, nextSearchAt: null })
    await wanted.save()
    // A format wanted only if this one didn't turn up stops now.
    for (const second of await WantedItem.findAll({ where: { preferId: wanted.get('id') } })) await orderHold(second)
  }
  work.set('status', 'available')
  await work.save()
  const requests: BookRequest[] = []
  for (const r of wanted ? await BookRequest.findAll({ where: { wantedId: wanted.get('id'), status: { [Op.ne]: 'declined' } } }) : []) {
    if (await claimRequest(r, work.get('id') as string)) requests.push(r)
  }
  const fromPack: string[] = []
  for (const m of extras) {
    try {
      if (await fileFromPack(sequelize, library, m)) fromPack.push(m.wanted.get('id') as string)
    } catch {
      // One broken issue in a pack doesn't undo the rest.
    }
  }
  if (fromPack.length) {
    report.pack = fromPack.length
    download.set('report', report)
    await download.save()
  }
  const added = say('{book} is now in {library} ({format}).', { book: book.authors.length ? say('{title} by {author}', { title: book.title, author: book.authors.join(', ') }) : book.title, library: library.get('name') as string, format: say(format) })
  const link = `#/work/${work.get('id')}`
  if (requests.length) await notify(host, { event: 'request.ready', userIds: requests.map((r) => r.get('userId') as string), title: say('Requested book ready'), body: added, link })
  await notify(host, {
    event: 'library.added',
    workId: work.get('id') as string,
    title: say('New book added'),
    body: fromPack.length ? say(fromPack.length === 1 ? '{added} One more issue from the same pack too.' : '{added} {count} more issues from the same pack too.', { added, count: fromPack.length }) : added,
    link
  })
  if (host) await cleanUpClient(host, download, seeding)
  return { imported: true }
}
