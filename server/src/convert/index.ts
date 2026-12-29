import { execFile } from 'node:child_process'
import { mkdir, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { readableEpub } from '../documents/cache.js'
import { offload } from '../jobs/offload.js'
import { DOCUMENT_EXT } from '../library/media-types.js'
import { sha256 } from '../sync/devices.js'
import { cacheDir, kepubFor } from '../sync/kepub.js'

/**
 * Turns an ebook into another format. EPUB, KEPUB, MOBI and plain text are written here, from
 * EPUB, Kindle books, FictionBook and documents. Anything else needs a converter the admin sets
 * (EBOOK_CONVERT_PATH, for example calibre's ebook-convert), called as `<command> <input> <output>`.
 */

export const TARGETS = ['epub', 'kepub', 'mobi', 'txt', 'pdf', 'azw3'] as const
export type Target = (typeof TARGETS)[number]

/** Changed when books come out differently, so ones made before are made again. */
const VERSION = 1
/** Converted books take at most this much room; those used longest ago go first. */
const LIMIT = 1024 * 1024 * 1024

const KINDLE = ['mobi', 'azw3']
const OWN: readonly Target[] = ['epub', 'kepub', 'mobi', 'txt']
const READ = ['epub', 'kepub', 'fb2', ...KINDLE, ...DOCUMENT_EXT]
/** What an outside converter can be given. */
const OUTSIDE = [...READ, 'pdf']

/** A file's format: `Book.kepub.epub` is a KEPUB. */
export function formatOf(file: string): string {
  const name = file.toLowerCase()
  return /\.kepub(\.epub)?$/.test(name) ? 'kepub' : path.extname(name).slice(1)
}

const command = () => process.env.EBOOK_CONVERT_PATH || null

/** The formats a file can be turned into on this server. */
export function targetsFor(file: string): Target[] {
  const from = formatOf(file)
  const own = READ.includes(from)
  return TARGETS.filter((t) => {
    if (t === from || (from === 'kepub' && t === 'epub')) return false
    return (own && OWN.includes(t)) || (!!command() && OUTSIDE.includes(from))
  })
}

const run = promisify(execFile)
const making = new Map<string, Promise<string>>()

/** Keeps the folder under its limit. Another request may be reading an old file, which goes on working after it is removed. */
async function prune(dir: string, keep: string) {
  const files: { at: string; size: number; used: number }[] = []
  for (const n of await readdir(dir)) {
    const at = path.join(dir, n)
    if (at === keep || /\.making\./.test(n)) continue
    const s = await stat(at).catch(() => null)
    if (s?.isFile()) files.push({ at, size: s.size, used: s.mtimeMs })
  }
  let total = (await stat(keep)).size
  for (const f of files.sort((a, b) => b.used - a.used)) {
    total += f.size
    if (total > LIMIT) await rm(f.at, { force: true })
  }
}

/** Makes a file once, whoever asks and however often, and keeps it until its book changes. */
async function kept(source: string, format: string, make: (to: string) => Promise<void>): Promise<string> {
  const info = await stat(source)
  const dir = path.join(cacheDir(), 'convert')
  const target = path.join(dir, `${sha256(`${VERSION}\0${path.resolve(source)}\0${info.size}\0${info.mtimeMs}`)}.${format}`)
  const going = making.get(target)
  if (going) return going
  const job = (async () => {
    await mkdir(dir, { recursive: true })
    if (await stat(target).catch(() => null)) {
      const now = new Date()
      await utimes(target, now, now).catch(() => undefined)
      return target
    }
    // Made under another name and moved into place, so a conversion that stopped half way is
    // never taken for a finished one. A converter reads the format from the ending, so it stays.
    const part = path.join(dir, `${path.basename(target, `.${format}`)}.${process.pid}-${Date.now()}.making.${format}`)
    try {
      await make(part)
      await rename(part, target)
    } catch (err) {
      await rm(part, { force: true }).catch(() => undefined)
      throw err
    }
    await prune(dir, target)
    return target
  })().finally(() => making.delete(target))
  making.set(target, job)
  return job
}

const written = (module: string, fn: string, from: string) => async (to: string) => writeFile(to, await offload<Uint8Array>(module, fn, [from]))

/** The book in another format, as a file in the cache; the file itself when it is in that format. */
export async function converted(source: string, to: Target): Promise<string> {
  const from = formatOf(source)
  if (from === to || (from === 'kepub' && to === 'epub')) return source
  if (!READ.includes(from) || !OWN.includes(to)) {
    const outside = command()
    if (!outside) throw Object.assign(new Error(`Converting ${from.toUpperCase()} to ${to.toUpperCase()} needs a converter; set EBOOK_CONVERT_PATH`), { status: 400 })
    return kept(source, to, async (part) => void (await run(outside, [source, part], { timeout: 10 * 60_000, maxBuffer: 16 * 1024 * 1024 })))
  }
  if (to === 'epub') {
    if (KINDLE.includes(from)) return kept(source, 'epub', written('convert/kindle', 'kindleEpub', source))
    if (from === 'fb2') return kept(source, 'epub', written('convert/fb2', 'fb2Epub', source))
    return readableEpub(source)
  }
  const epub = await converted(source, 'epub')
  if (to === 'kepub') return kepubFor(epub)
  return kept(epub, to, written('convert/from-epub', to === 'mobi' ? 'epubMobi' : 'epubText', epub))
}
