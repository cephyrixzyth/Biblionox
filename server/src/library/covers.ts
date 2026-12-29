import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { unzipSync } from 'fflate'
import { readFileSync } from 'node:fs'
import { tool } from '../acquisition/media.js'
import { CONVERTIBLE } from '../comics/archive.js'
import { offload } from '../jobs/offload.js'
import { Edition, File, Holding, MetadataValue, Work } from '../model/index.js'
import { epubCover } from '../sync/covers.js'
import { cacheDir } from '../sync/kepub.js'
import { USER_SOURCE } from './metadata.js'
import { mobiCover } from './mobi.js'
import { fetchCoverImage } from './write-files.js'
import { TAGGED_AUDIO } from './media-types.js'

/**
 * Cover art for a work, found once and kept in the cache until the work's files or chosen cover
 * change. Looked for in this order:
 *  1. a cover the person chose (their own metadata value),
 *  2. a picture beside the files: cover.jpg, folder.jpg and the like, or one named like the file,
 *  3. the picture inside a file: the cover of an EPUB or Kindle file, audio cover art, the first
 *     page of a comic,
 *  4. the cover a metadata provider gave when the book was matched,
 *  5. the first page of a PDF, drawn. It comes last because it is often a plain title page.
 */

const IMAGE_EXT = ['jpg', 'jpeg', 'png', 'webp']
const TYPES: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' }
/** Names people and other apps give the cover picture in a book's folder, best first. */
const COVER_NAMES = ['cover', 'folder', 'front', 'poster', 'book', 'thumb', 'thumbnail']
const AUDIO = TAGGED_AUDIO
const MAX_ARCHIVE = 400 * 1024 * 1024
const MAX_PICTURE = 15 * 1024 * 1024
/** Widths the apps ask for; anything else is served at full size. */
export const COVER_WIDTHS = [240, 480, 960]

export interface CoverFile {
  path: string
  type: string
}

const coverDir = () => path.join(cacheDir(), 'covers', 'works')

/**
 * Where covers people upload are kept. They aren't made again, so they live beside the database
 * (in Docker, /data/covers) rather than in the cache. COVERS_DIR overrides.
 */
export function uploadedCoversDir(): string {
  if (process.env.COVERS_DIR) return path.resolve(process.env.COVERS_DIR)
  if (process.env.DB_STORAGE && process.env.DB_STORAGE !== ':memory:') return path.join(path.dirname(path.resolve(process.env.DB_STORAGE)), 'covers')
  return path.resolve('data', 'covers')
}

/** A chosen cover's stored value: an http(s) address, or "upload:<file>" for a picture someone uploaded. */
const UPLOAD = 'upload:'

const SIGNATURES: [string, (b: Uint8Array) => boolean][] = [
  ['jpg', (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['png', (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47],
  ['webp', (b) => String.fromCharCode(...b.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...b.subarray(8, 12)) === 'WEBP']
]

/** The picture type from its first bytes; null for anything that isn't a JPEG, PNG or WebP. */
export function imageKind(bytes: Uint8Array): 'jpg' | 'png' | 'webp' | null {
  return (SIGNATURES.find(([, test]) => bytes.length > 12 && test(bytes))?.[0] as 'jpg' | 'png' | 'webp' | undefined) ?? null
}

/** Keeps an uploaded cover and returns the value to store as the person's chosen cover. */
export async function saveUploadedCover(workId: string, bytes: Uint8Array): Promise<string> {
  const kind = imageKind(bytes)
  if (!kind) throw new Error('The picture must be a JPEG, PNG or WebP')
  if (bytes.length > MAX_PICTURE) throw new Error('The picture is too big')
  const dir = uploadedCoversDir()
  await mkdir(dir, { recursive: true })
  const name = `${workId}-${Date.now().toString(36)}.${kind}`
  await writeFile(path.join(dir, name), bytes)
  return `${UPLOAD}${name}`
}

/** Removes an uploaded cover's file, if the stored value names one. */
export async function forgetUploadedCover(value: unknown): Promise<void> {
  if (typeof value !== 'string' || !value.startsWith(UPLOAD)) return
  const name = path.basename(value.slice(UPLOAD.length))
  await unlink(path.join(uploadedCoversDir(), name)).catch(() => undefined)
}
const extOf = (p: string) => path.extname(p).slice(1).toLowerCase()

async function exists(p: string) {
  try {
    return (await stat(p)).isFile()
  } catch {
    return false
  }
}

async function filesOf(workId: string) {
  const rows = await File.findAll({
    attributes: ['path', 'size', 'trackIndex'],
    include: [{ model: Holding, as: 'holding', required: true, attributes: [], include: [{ model: Edition, as: 'edition', required: true, attributes: [], where: { workId } }] }],
    order: [
      ['trackIndex', 'ASC'],
      ['path', 'ASC']
    ]
  })
  return rows.map((r) => r.get('path') as string)
}

async function chosenUrls(workId: string) {
  const rows = await MetadataValue.findAll({ where: { entityType: 'work', entityId: workId, field: 'coverUrl' }, order: [['updatedAt', 'DESC']] })
  const urls = rows
    .map((r) => ({ source: r.get('source') as string, url: r.get('value') }))
    .filter((r): r is { source: string; url: string } => typeof r.url === 'string' && (/^https?:\/\//i.test(r.url) || (r.source === USER_SOURCE && r.url.startsWith(UPLOAD))))
  return { user: urls.find((u) => u.source === USER_SOURCE)?.url, provider: urls.find((u) => u.source !== USER_SOURCE)?.url }
}

/** A picture beside the files: a cover by name, one named like a file, or the only picture in a folder that holds just this book. */
export async function sidecarCover(files: string[]): Promise<string | null> {
  const dirs = [...new Set(files.map((f) => path.dirname(f)))]
  const mine = new Set(files.map((f) => path.resolve(f)))
  for (const dir of dirs) {
    let names: string[]
    try {
      names = await readdir(dir)
    } catch {
      continue
    }
    const images = names.filter((n) => IMAGE_EXT.includes(extOf(n)) && !n.startsWith('.'))
    if (!images.length) continue
    const byStem = new Map(images.map((n) => [path.basename(n, path.extname(n)).toLowerCase(), n]))
    // Named like one of this book's files, as periodicals and comics are kept.
    for (const f of files.filter((f) => path.dirname(f) === dir)) {
      const hit = byStem.get(path.basename(f, path.extname(f)).toLowerCase())
      if (hit && (await exists(path.join(dir, hit)))) return path.join(dir, hit)
    }
    // A folder that holds only this book's files: its cover by name, or its only picture.
    const others = names.filter((n) => !IMAGE_EXT.includes(extOf(n)) && !mine.has(path.resolve(dir, n)) && /\.(epub|kepub|pdf|mobi|azw3|fb2|cbz|cbr|cb7|cbt|mp3|m4b|m4a|aac|flac|ogg|opus|wav)$/i.test(n))
    if (others.length) continue
    for (const name of COVER_NAMES) {
      const hit = byStem.get(name)
      if (hit && (await exists(path.join(dir, hit)))) return path.join(dir, hit)
    }
    if (images.length === 1 && (await exists(path.join(dir, images[0])))) return path.join(dir, images[0])
  }
  return null
}

const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/** The first page of a CBZ file. Reads the whole comic, so it is run on the helper thread (see offload). */
export function cbzFirstPageOf(file: string): { data: Uint8Array; ext: string } | null {
  return cbzFirstPage(new Uint8Array(readFileSync(file)))
}

/** The first page of a CBZ, in reading order. */
function cbzFirstPage(bytes: Uint8Array): { data: Uint8Array; ext: string } | null {
  const names: string[] = []
  unzipSync(bytes, {
    filter: (f) => {
      if (IMAGE_EXT.includes(extOf(f.name)) && !f.name.split('/').some((p) => p.startsWith('.') || p === '__MACOSX')) names.push(f.name)
      return false
    }
  })
  if (!names.length) return null
  const first = names.sort(natural.compare)[0]
  const data = unzipSync(bytes, { filter: (f) => f.name === first })[first]
  return data ? { data, ext: extOf(first) === 'jpeg' ? 'jpg' : extOf(first) } : null
}

export function ffmpeg(args: string[], timeoutMs = 30_000): Promise<boolean> {
  const bin = tool('ffmpeg')
  if (!bin) return Promise.resolve(false)
  return new Promise((resolve) => {
    const child = spawn(bin, ['-v', 'error', '-y', ...args], { stdio: 'ignore' })
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    child.on('error', () => resolve(false))
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve(code === 0)
    })
  })
}

/** Writes the cover from inside a file to `out` (without extension); returns the full path written. */
async function embeddedCover(file: string, out: string): Promise<string | null> {
  const e = extOf(file)
  try {
    if (e === 'epub' || e === 'kepub') {
      const info = await stat(file)
      if (info.size > MAX_ARCHIVE) return null
      const c = epubCover(new Uint8Array(await readFile(file)))
      if (!c || c.data.length > MAX_PICTURE) return null
      const ext = Object.entries(TYPES).find(([, t]) => t === c.type)?.[0] ?? 'jpg'
      await writeFile(`${out}.${ext}`, c.data)
      return `${out}.${ext}`
    }
    if (e === 'cbz') {
      const info = await stat(file)
      if (info.size > MAX_ARCHIVE) return null
      const page = await offload<{ data: Uint8Array; ext: string } | null>('library/covers', 'cbzFirstPageOf', [file])
      if (!page) return null
      await writeFile(`${out}.${page.ext}`, page.data)
      return `${out}.${page.ext}`
    }
    if (e === 'pdf' || CONVERTIBLE.has(e)) {
      const [module, fn] = e === 'pdf' ? ['library/pdf', 'pdfFirstPageOf'] : ['comics/archive-peek', 'archiveFirstPageOf']
      const page = await offload<{ data: Uint8Array; ext: string } | null>(module, fn, [file])
      if (!page || page.data.length > MAX_PICTURE) return null
      await writeFile(`${out}.${page.ext}`, page.data)
      return `${out}.${page.ext}`
    }
    if (e === 'mobi' || e === 'azw3') {
      const picture = mobiCover(file)
      const kind = picture && imageKind(picture)
      if (!kind || picture.length > MAX_PICTURE) return null
      await writeFile(`${out}.${kind}`, picture)
      return `${out}.${kind}`
    }
    if (AUDIO.has(e)) {
      // The attached picture, as a JPEG no wider than the largest size the apps ask for.
      const target = `${out}.jpg`
      const ok = await ffmpeg(['-i', file, '-map', '0:v:0', '-frames:v', '1', '-vf', `scale='min(iw,${COVER_WIDTHS.at(-1)})':-2`, '-q:v', '3', target])
      return ok && (await exists(target)) ? target : null
    }
  } catch {
    return null
  }
  return null
}

async function download(url: string, out: string): Promise<string | null> {
  const img = await fetchCoverImage(url)
  if (!img) return null
  await writeFile(`${out}.${img.ext}`, img.data)
  return `${out}.${img.ext}`
}

/** What the cover depends on: the files (and their change times) and the chosen cover addresses. */
async function keyFor(workId: string, files: string[], urls: { user?: string; provider?: string }) {
  const h = createHash('sha256').update(`v1\0${workId}\0${urls.user ?? ''}\0${urls.provider ?? ''}`)
  for (const f of files.slice(0, 50)) {
    let m = 0
    try {
      m = (await stat(f)).mtimeMs
    } catch {
      // A missing file still counts; when it comes back the key changes.
    }
    h.update(`\0${f}\0${m}`)
  }
  // A picture added beside the files changes the folder's time.
  for (const d of [...new Set(files.map((f) => path.dirname(f)))].slice(0, 5)) {
    try {
      h.update(`\0${d}\0${(await stat(d)).mtimeMs}`)
    } catch {
      // Folder gone.
    }
  }
  return h.digest('hex').slice(0, 32)
}

/** Marks a book no cover was found for, and holds the book's id. Renamed when more kinds of file are looked into, so those books are looked at again. */
const NOTHING = 'none2'

async function cached(dir: string, key: string): Promise<CoverFile | null | undefined> {
  for (const ext of Object.keys(TYPES)) {
    const p = path.join(dir, `${key}.${ext}`)
    if (await exists(p)) return { path: p, type: TYPES[ext] }
  }
  if (await exists(path.join(dir, `${key}.${NOTHING}`))) return null
  return undefined
}

/** Files a cover can be taken from. */
const MAY_HOLD_COVER = new Set(['epub', 'kepub', 'pdf', 'mobi', 'azw3', 'cbz', ...CONVERTIBLE, ...AUDIO])

/**
 * Which of these books are known to have no cover: one was looked for and not found, or none of
 * their files could have one. `books` are the ones with no picture beside them and none from a
 * source, each with its paths in track order. Files are not opened here, so a book nobody has
 * looked at yet counts as having a cover.
 */
export async function withoutCover(books: Map<string, string[]>): Promise<Set<string>> {
  const out = new Set<string>()
  for (const [id, files] of books) if (!files.some((f) => MAY_HOLD_COVER.has(extOf(f)))) out.add(id)
  // Only books a look came up empty for are checked on disk: working out the key of every book in
  // a large library takes minutes.
  const dir = coverDir()
  const marks = (await readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith(`.${NOTHING}`))
  for (let i = 0; i < marks.length; i += 50) {
    await Promise.all(
      marks.slice(i, i + 50).map(async (mark) => {
        const id = await readFile(path.join(dir, mark), 'utf8').catch(() => '')
        const files = books.get(id)
        // The mark is out of date once the book's files have changed.
        if (files && !out.has(id) && mark === `${await keyFor(id, files, {})}.${NOTHING}`) out.add(id)
      })
    )
  }
  return out
}

async function find(workId: string): Promise<CoverFile | null> {
  if (!(await Work.findByPk(workId, { attributes: ['id'] }))) return null
  const [files, urls] = await Promise.all([filesOf(workId), chosenUrls(workId)])
  const dir = coverDir()
  await mkdir(dir, { recursive: true })
  const key = await keyFor(workId, files, urls)
  const hit = await cached(dir, key)
  if (hit !== undefined) return hit

  const tmp = path.join(dir, `.${key}.${process.pid}.${Date.now()}`)
  let made: string | null = null
  let source: string | null = null
  if (urls.user?.startsWith(UPLOAD)) {
    const file = path.join(uploadedCoversDir(), path.basename(urls.user.slice(UPLOAD.length)))
    if (await exists(file)) source = file
  } else if (urls.user) made = await download(urls.user, tmp)
  if (!made && !source) source = await sidecarCover(files)
  if (!made && !source) {
    // Ebooks and comics first: their covers are usually the better picture.
    const ordered = files.filter((f) => extOf(f) !== 'pdf').sort((a, b) => Number(AUDIO.has(extOf(a))) - Number(AUDIO.has(extOf(b))))
    for (const f of ordered.slice(0, 5)) {
      made = await embeddedCover(f, tmp)
      if (made) break
    }
  }
  if (!made && !source && urls.provider) made = await download(urls.provider, tmp)
  if (!made && !source) {
    for (const f of files.filter((f) => extOf(f) === 'pdf').slice(0, 3)) {
      made = await embeddedCover(f, tmp)
      if (made) break
    }
  }

  if (source) {
    const info = await stat(source).catch(() => null)
    if (!info || info.size > MAX_PICTURE) source = null
  }
  if (source) {
    const ext = extOf(source) === 'jpeg' ? 'jpg' : extOf(source)
    const final = path.join(dir, `${key}.${ext}`)
    await writeFile(final, await readFile(source))
    return { path: final, type: TYPES[ext] }
  }
  if (made) {
    const ext = extOf(made)
    const final = path.join(dir, `${key}.${ext}`)
    await rename(made, final)
    return { path: final, type: TYPES[ext] ?? 'image/jpeg' }
  }
  await writeFile(path.join(dir, `${key}.${NOTHING}`), workId)
  return null
}

/** A cover the book could have: one inside or beside its files, or one a metadata source gave. */
export interface CoverChoice {
  /** "beside", "file:<n>" or "provider:<plugin id>". */
  id: string
  /** The file it is in, or the source that gave it. */
  from: string
  /** The picture's address, for one a metadata source gave. */
  url?: string
}

/** Kinds of file a cover can be taken from. */
const CARRIES_COVER = new Set(['epub', 'kepub', 'cbz', 'pdf', 'mobi', 'azw3', ...CONVERTIBLE, ...AUDIO])

/** One file of each kind that can carry a cover: the tracks of an audiobook all have the same one. */
function coverFiles(files: string[]): string[] {
  const kinds = new Map<string, string>()
  for (const f of files) if (CARRIES_COVER.has(extOf(f))) kinds.set(AUDIO.has(extOf(f)) ? 'audio' : extOf(f), kinds.get(AUDIO.has(extOf(f)) ? 'audio' : extOf(f)) ?? f)
  return [...kinds.values()]
}

/** The picture behind a "beside" or "file:<n>" choice, made once and kept; null when there is none. */
export async function choicePicture(workId: string, choice: string): Promise<CoverFile | null> {
  const files = await filesOf(workId)
  const n = /^file:(\d+)$/.exec(choice)?.[1]
  const file = choice === 'beside' ? await sidecarCover(files) : n ? coverFiles(files)[Number(n)] : undefined
  if (!file) return null
  if (choice === 'beside') return { path: file, type: TYPES[extOf(file)] }
  const dir = path.join(coverDir(), 'choices')
  await mkdir(dir, { recursive: true })
  const key = createHash('sha256').update(`${file}\0${(await stat(file).catch(() => null))?.mtimeMs ?? 0}`).digest('hex').slice(0, 32)
  const hit = await cached(dir, key)
  if (hit !== undefined) return hit
  const made = await slot(() => embeddedCover(file, path.join(dir, `.${key}.${randomUUID()}`)))
  if (!made) {
    await writeFile(path.join(dir, `${key}.${NOTHING}`), '')
    return null
  }
  const final = path.join(dir, `${key}.${extOf(made)}`)
  await rename(made, final)
  return { path: final, type: TYPES[extOf(made)] ?? 'image/jpeg' }
}

/** Every cover the book's own files and its matched details offer. Files are opened to see whether they have one. */
export async function coverChoices(workId: string): Promise<CoverChoice[]> {
  const files = await filesOf(workId)
  const out: CoverChoice[] = []
  const beside = await sidecarCover(files)
  if (beside) out.push({ id: 'beside', from: path.basename(beside) })
  for (const [i, f] of coverFiles(files).entries()) if (await choicePicture(workId, `file:${i}`)) out.push({ id: `file:${i}`, from: path.basename(f) })
  const rows = await MetadataValue.findAll({ where: { entityType: 'work', entityId: workId, field: 'coverUrl' }, order: [['source', 'ASC']] })
  for (const r of rows) {
    const source = r.get('source') as string
    const url = r.get('value')
    if (source.startsWith('provider:') && typeof url === 'string' && /^https?:\/\//i.test(url)) out.push({ id: source, from: source.slice('provider:'.length), url })
  }
  return out
}

// One look per work at a time, and only a few at once, so a page of new books doesn't start dozens of ffmpeg runs.
const inFlight = new Map<string, Promise<CoverFile | null>>()
let running = 0
const waiting: (() => void)[] = []
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= 4) await new Promise<void>((r) => waiting.push(r))
  running++
  try {
    return await fn()
  } finally {
    running--
    waiting.shift()?.()
  }
}

/** The work's cover, or null when it has none anywhere. */
export function workCover(workId: string): Promise<CoverFile | null> {
  let p = inFlight.get(workId)
  if (!p) {
    p = slot(() => find(workId)).finally(() => inFlight.delete(workId))
    inFlight.set(workId, p)
  }
  return p
}

const sizing = new Map<string, Promise<CoverFile>>()

/** The cover at a smaller width, made with ffmpeg when it's installed; the full picture otherwise. */
export async function sizedCover(cover: CoverFile, width: number): Promise<CoverFile> {
  if (!COVER_WIDTHS.includes(width) || !tool('ffmpeg')) return cover
  const out = cover.path.replace(/\.[a-z]+$/, `-w${width}.jpg`)
  if (await exists(out)) return { path: out, type: 'image/jpeg' }
  // A grid asks for the same cover from several tabs or phones at once: make it once. Each run
  // also writes to its own temporary file, so two runs never write into the same one.
  let p = sizing.get(out)
  if (!p) {
    p = (async () => {
      const tmp = `${out}.${randomUUID()}.tmp.jpg`
      const ok = await slot(() => ffmpeg(['-i', cover.path, '-frames:v', '1', '-vf', `scale='min(iw,${width})':-2`, '-q:v', '4', tmp]))
      if (!ok || !(await exists(tmp))) {
        await rm(tmp, { force: true }).catch(() => undefined)
        return cover
      }
      await rename(tmp, out)
      return { path: out, type: 'image/jpeg' }
    })().finally(() => sizing.delete(out))
    sizing.set(out, p)
  }
  return p
}
