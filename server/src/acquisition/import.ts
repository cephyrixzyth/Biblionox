import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { copyFile, link, rm } from 'node:fs/promises'
import path from 'node:path'
import { Op, type Sequelize } from 'sequelize'
import { DEFAULT_TEMPLATE, renderTemplate, safeSegment, type TemplateValues } from '../housekeeping/template.js'
import { pathHash } from '../library/paths.js'
import {
  BookRequest,
  ClientConnection,
  Download,
  Edition,
  File,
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
import { mapPath } from './connections.js'
import { cleanUpClient, failDownload, notify } from './engine.js'
import { archivePageCount, needsConversion } from '../comics/archive.js'
import { cbzImageCount, decodeEdges, epubMetadata, probe, tool, toM4b } from './media.js'
import { fileFromPack, packMatches, pickPackFile, type PackMatch } from './packs.js'
import { FILE_TYPES, matchScore, type WantedBook } from './release.js'
import { bookOf, loadWork, profileRules } from './wanted.js'

export const MP3_TO_M4B_SETTING = 'acquisition.mp3ToM4b'
export const M4B_BITRATE_SETTING = 'acquisition.m4bBitrate'

const MIME: Record<string, string> = {
  epub: 'application/epub+zip',
  kepub: 'application/epub+zip',
  pdf: 'application/pdf',
  mobi: 'application/x-mobipocket-ebook',
  azw3: 'application/vnd.amazon.ebook',
  cbz: 'application/vnd.comicbook+zip',
  cbr: 'application/vnd.comicbook-rar',
  mp3: 'audio/mpeg',
  m4b: 'audio/mp4',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  opus: 'audio/opus'
}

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
  checks.push({ name: 'files', ok: files.length > 0, detail: files.length ? `${files.length} ${format} file${files.length === 1 ? '' : 's'}` : `No ${format} files in the download` })
  if (!files.length) return { checks, durations }

  if (format === 'ebook' && ['epub', 'kepub'].includes(ext(files[0]))) {
    const opf = epubMetadata(files[0])
    if (!opf) checks.push({ name: 'title', ok: false, detail: 'The EPUB could not be opened' })
    else {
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
    const images = cbzImageCount(files[0])
    checks.push({ name: 'archive', ok: !!images, detail: images === null ? 'The CBZ could not be opened' : `${images} pages` })
  } else if (format === 'comic' && needsConversion(files[0])) {
    const images = await archivePageCount(files[0])
    checks.push({ name: 'archive', ok: !!images, detail: images === null ? 'The archive could not be opened' : `${images} pages` })
  }
  if (!checks.some((c) => c.name === 'title')) {
    checks.push({ name: 'title', ok: matchScore(sourceName, book) >= 0.6 ? true : null, detail: `Release "${sourceName}"` })
  }
  return { checks, durations }
}

const LIBRARY_PREFERENCE: Record<AcquireFormat, LibraryType[]> = { ebook: ['books'], audiobook: ['audiobooks', 'books'], comic: ['comics', 'manga'] }

export async function targetLibrary(libraryId: string | null, format: AcquireFormat) {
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

export function templateValues(book: WantedBook, work: Work, format: AcquireFormat): TemplateValues {
  return {
    author: book.authors[0],
    authors: book.authors.join(', '),
    title: book.title,
    subtitle: (work.get('subtitle') as string) ?? undefined,
    series: book.series,
    position: book.position,
    year: book.year ? String(book.year) : undefined,
    format
  }
}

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
    // Copied without holding up the server; a half-made copy is removed so it is never taken for the book.
    try {
      await copyFile(from, to)
    } catch (err) {
      await rm(to, { force: true }).catch(() => undefined)
      throw err
    }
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
      const chosen = pickPackFile(comics, book.position)
      if (chosen) files = [chosen]
      extras = await packMatches(work, comics.filter((f) => f !== files[0]))
    }
  }
  const known = format === 'audiobook' ? await expectedRuntime(host, work, book) : null
  const { checks, durations } = await runChecks(files, format, book, rules.languages, work, download.get('title') as string, known)
  const report: ImportReport = { checks }
  const failed = checks.find((c) => c.ok === false)
  if (failed) {
    download.set('report', report)
    const research = await failDownload(download, `Import check failed: ${failed.detail}`)
    return { imported: false, research }
  }

  const library = await targetLibrary(wanted?.get('libraryId') as string | null, format)
  const root = library ? ((library.get('folders') as string[]) ?? [])[0] : null
  if (!library || !root) {
    download.set('report', report)
    await failDownload(download, `No ${format} library with a folder to file this into`, { blocklist: false })
    return { imported: false }
  }
  const template = ((library.get('settings') as { template?: string })?.template || DEFAULT_TEMPLATE).trim()
  const folder = path.join(root, ...renderTemplate(template, templateValues(book, work, format)))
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
      year: book.year ? String(book.year) : undefined,
      chapters: files.map((f, i) => ({ title: `Chapter ${i + 1}`, durationSec: durations.get(f) ?? 0 })),
      bitrate: await setting(M4B_BITRATE_SETTING, '64k')
    })
    placed.push({ path: out, size: statSync(out).size, durationSec: (await probe(out))?.durationSec })
    report.method = 'converted'
  } else {
    let method: 'hardlink' | 'copy' = 'hardlink'
    for (const [i, f] of files.entries()) {
      // Single-file books take the title as their name; audio tracks keep theirs.
      const name = files.length === 1 ? `${safeSegment(book.title) || 'Book'}.${ext(f)}` : path.basename(f)
      const to = freeName(folder, name)
      if ((await place(f, to)) === 'copy') method = 'copy'
      placed.push({ path: to, size: statSync(to).size, durationSec: durations.get(f), trackIndex: files.length > 1 ? i + 1 : undefined })
    }
    report.method = method
  }
  report.files = placed.map((p) => p.path)
  report.folder = folder

  const holding = await sequelize.transaction(async (transaction) => {
    const total = placed.reduce((n, p) => n + (p.durationSec ?? 0), 0)
    const edition = await Edition.create({ workId: work.get('id'), format, durationSec: format === 'audiobook' && total ? total : null }, { transaction })
    const h = await Holding.create({ kind: 'local', libraryId: library.get('id'), folder, editionId: edition.get('id') }, { transaction })
    for (const p of placed) {
      await File.create(
        { holdingId: h.get('id'), path: p.path, pathHash: pathHash(p.path), size: p.size, mime: MIME[ext(p.path)], durationSec: p.durationSec, trackIndex: p.trackIndex, mtime: new Date() },
        { transaction }
      )
    }
    return h
  })

  download.set({ status: 'imported', progress: 1, report, holdingId: holding.get('id'), error: null })
  await download.save()
  if (wanted) {
    wanted.set('status', 'imported')
    await wanted.save()
  }
  work.set('status', 'available')
  await work.save()
  const requests = wanted ? await BookRequest.findAll({ where: { wantedId: wanted.get('id'), status: { [Op.ne]: 'declined' } } }) : []
  for (const r of requests) {
    r.set('status', 'available')
    await r.save()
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
  const added = `${book.title}${book.authors.length ? ` by ${book.authors.join(', ')}` : ''} is now in ${library.get('name')} (${format}).`
  const link = `#/work/${work.get('id')}`
  if (requests.length) await notify(host, { event: 'request.ready', userIds: requests.map((r) => r.get('userId') as string), title: 'Requested book ready', body: added, link })
  await notify(host, {
    event: 'library.added',
    workId: work.get('id') as string,
    title: 'New book added',
    body: `${added}${fromPack.length ? ` ${fromPack.length} more issue${fromPack.length === 1 ? '' : 's'} from the same pack too.` : ''}`,
    link
  })
  if (host) await cleanUpClient(host, download, seeding)
  return { imported: true }
}
