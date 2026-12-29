import { closeSync, createReadStream, createWriteStream, existsSync, mkdirSync, openSync, readSync, rmSync, statSync, writeSync } from 'node:fs'
import path from 'node:path'
import { copyIntoPlace } from '../library/place.js'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { randomUUID } from 'node:crypto'
import { Unzip, UnzipInflate, UnzipPassThrough } from 'fflate'
import type { Sequelize } from 'sequelize'
import type { DiscoveryItem } from '@biblionox/sdk'
import { DEFAULT_TEMPLATE, renderTemplate, safeSegment } from '../housekeeping/template.js'
import { freeName, targetLibrary } from '../acquisition/import.js'
import { findOrCreateWork } from '../acquisition/wanted.js'
import { pathHash } from '../library/paths.js'
import { MIME_TYPES } from '../library/media-types.js'
import { Edition, File, Holding, type Format, type Library, type Work } from '../model/index.js'
import { cacheDir } from '../sync/kepub.js'
import { guardedFetch } from '../net/guard.js'

const LIMITS = { epub: 150 * 1024 * 1024, pdf: 300 * 1024 * 1024, 'zip-mp3': 2 * 1024 * 1024 * 1024 }
const AUDIO = /\.(mp3|m4a|m4b|ogg|opus|flac)$/i

/** Downloads a URL into a file, stopping past the size limit. */
export async function download(url: string, to: string, limit: number, options: Parameters<typeof guardedFetch>[2] = {}) {
  if (!/^https?:\/\//i.test(url)) throw new Error('Only web addresses can be downloaded')
  const res = await guardedFetch(url, { headers: { 'User-Agent': 'Biblionox (self-hosted library)' } }, options)
  if (!res.ok || !res.body) throw new Error(`The site answered ${res.status}`)
  const declared = Number(res.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > limit) throw new Error('The file is larger than allowed')
  let seen = 0
  const counter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      seen += chunk.length
      if (seen > limit) cb(new Error('The file is larger than allowed'))
      else cb(null, chunk)
    }
  })
  await pipeline(Readable.fromWeb(res.body as never), counter, createWriteStream(to))
  return seen
}

const head = (file: string, n: number) => {
  const fd = openSync(file, 'r')
  try {
    const buf = Buffer.alloc(n)
    return buf.subarray(0, readSync(fd, buf, 0, n, 0))
  } finally {
    closeSync(fd)
  }
}
const isZip = (file: string) => {
  const h = head(file, 4)
  return h[0] === 0x50 && h[1] === 0x4b && h[2] === 0x03 && h[3] === 0x04
}
const isPdf = (file: string) => head(file, 5).toString('latin1') === '%PDF-'

/**
 * Unpacks the audio files of a ZIP into a folder as it reads, so a large audiobook never sits in
 * memory whole. Returns the files in name order.
 */
export async function unpackAudio(zip: string, folder: string): Promise<{ path: string; size: number }[]> {
  const out: { name: string; path: string; size: number }[] = []
  let failure: Error | null = null
  const uz = new Unzip()
  uz.register(UnzipInflate)
  uz.register(UnzipPassThrough)
  uz.onfile = (file) => {
    if (!AUDIO.test(file.name) || file.name.includes('..')) return
    const to = freeName(folder, safeSegment(path.basename(file.name)) || `Track ${out.length + 1}.mp3`)
    const fd = openSync(to, 'w')
    const entry = { name: file.name, path: to, size: 0 }
    out.push(entry)
    file.ondata = (err, data, final) => {
      if (err) failure = err
      else {
        writeSync(fd, data)
        entry.size += data.length
      }
      if (err || final) closeSync(fd)
    }
    file.start()
  }
  for await (const chunk of createReadStream(zip)) {
    uz.push(chunk as Uint8Array)
    if (failure) throw failure
  }
  uz.push(new Uint8Array(0), true)
  if (failure) throw failure
  return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })).map(({ path: p, size }) => ({ path: p, size }))
}

/** The folder a new book goes in by the library's naming template, made ready. */
export function bookFolder(library: Library, root: string, book: { title: string; authors: string[]; format: Format }): string {
  const template = ((library.get('settings') as { template?: string })?.template || DEFAULT_TEMPLATE).trim()
  const folder = path.join(root, ...renderTemplate(template, { author: book.authors[0], authors: book.authors.join(', '), title: book.title, format: book.format }))
  // A template can't climb out of the library folder.
  if (!path.resolve(folder).startsWith(path.resolve(root) + path.sep)) throw new Error('The naming template leads outside the library folder')
  mkdirSync(folder, { recursive: true })
  return folder
}

/** Records files already in place as a copy of a book. */
export async function recordCopy(sequelize: Sequelize, work: Work, library: Library, copy: { folder: string; format: Format; language?: string | null; publisher?: string | null; releaseDate?: string | null; files: { path: string; size: number; trackIndex?: number }[] }) {
  return sequelize.transaction(async (transaction) => {
    const edition = await Edition.create({ workId: work.get('id'), format: copy.format, language: copy.language ?? null, publisher: copy.publisher?.slice(0, 255) ?? null, releaseDate: copy.releaseDate ?? null }, { transaction })
    const holding = await Holding.create({ kind: 'local', libraryId: library.get('id'), folder: copy.folder, editionId: edition.get('id') }, { transaction })
    const files: File[] = []
    for (const p of copy.files) {
      const mime = MIME_TYPES[path.extname(p.path).slice(1).toLowerCase()]
      files.push(await File.create({ holdingId: holding.get('id'), path: p.path, pathHash: pathHash(p.path), size: p.size, mime, trackIndex: p.trackIndex, mtime: new Date() }, { transaction }))
    }
    if (['wanted', 'missing'].includes(work.get('status') as string)) await work.update({ status: 'available' }, { transaction })
    return { holding, files }
  })
}

/** The library a new book goes into, with its folder; throws when there is none. */
export async function libraryFor(libraryId: string | null, format: 'ebook' | 'audiobook' | 'comic'): Promise<{ library: Library; root: string }> {
  const library = await targetLibrary(libraryId, format)
  const root = library ? ((library.get('folders') as string[]) ?? [])[0] : null
  if (!library || !root) throw new Error(`There's no ${format === 'audiobook' ? 'audiobook' : format === 'comic' ? 'comic' : 'book'} library with a folder to put it in`)
  return { library, root }
}

export interface AddResult {
  workId: string
  holdingId: string
  libraryId: string
  files: string[]
}

/**
 * Adds a free book from a discovery row to the library: downloads its file, files it by the
 * library's naming template and records the copy. EPUB and PDF go to a book library; a ZIP of
 * MP3s (free audiobooks) is unpacked into an audiobook library.
 */
export async function addFreeBook(sequelize: Sequelize, item: DiscoveryItem, opts: { libraryId?: string | null; work?: string } = {}): Promise<AddResult> {
  const d = item.download
  if (!d) throw new Error('This book has no file to download')
  const format = d.type === 'zip-mp3' ? 'audiobook' : 'ebook'
  const { library, root } = await libraryFor(opts.libraryId ?? null, format)

  const tmpDir = path.join(cacheDir(), 'discovery', 'downloads')
  mkdirSync(tmpDir, { recursive: true })
  const tmp = path.join(tmpDir, randomUUID())
  try {
    await download(d.url, tmp, LIMITS[d.type])
    if (d.type === 'epub' && !isZip(tmp)) throw new Error('The download is not an EPUB file')
    if (d.type === 'pdf' && !isPdf(tmp)) throw new Error('The download is not a PDF file')
    if (d.type === 'zip-mp3' && !isZip(tmp)) throw new Error('The download is not a ZIP file')

    const { work } = await findOrCreateWork(sequelize, { title: item.title, authors: item.authors, language: item.language, description: item.summary })
    const folder = bookFolder(library, root, { title: item.title, authors: item.authors, format })

    const placed: { path: string; size: number; trackIndex?: number }[] = []
    if (d.type === 'zip-mp3') {
      const tracks = await unpackAudio(tmp, folder)
      if (!tracks.length) throw new Error('The ZIP has no audio files')
      for (const [n, t] of tracks.entries()) placed.push({ ...t, trackIndex: n + 1 })
    } else {
      const to = freeName(folder, `${safeSegment(item.title) || 'Book'}.${d.type}`)
      await copyIntoPlace(tmp, to)
      placed.push({ path: to, size: statSync(to).size })
    }

    const { holding } = await recordCopy(sequelize, work, library, { folder, format, language: item.language, files: placed })
    return { workId: work.get('id') as string, holdingId: holding.get('id') as string, libraryId: library.get('id') as string, files: placed.map((p) => p.path) }
  } finally {
    if (existsSync(tmp)) rmSync(tmp, { force: true })
  }
}
