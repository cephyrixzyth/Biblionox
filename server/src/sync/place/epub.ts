import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { unzipSync } from 'fflate'
import { cfiSteps, koreaderPath, parseCfi, parseKoreaderPath, spotFromCfi, spotFromKoreaderPath } from './translate.js'
import { elementsOf, parseXhtml, type El } from './xhtml.js'

/** A chapter bigger than this once unpacked is left alone; the position falls back to a percentage. */
const MAX_CHAPTER = 16 * 1024 * 1024

interface Book {
  /** Which child of the package the reading order is, as a CFI step (6 in nearly every book). */
  spineStep: number
  /** The chapter files in reading order, as paths inside the EPUB. A null is an entry with no file. */
  chapters: (string | null)[]
}

const utf8 = (b: Uint8Array) => Buffer.from(b).toString('utf8')

function readBook(zip: Uint8Array): Book | null {
  const first = unzipSync(zip, { filter: (f) => f.name === 'META-INF/container.xml' || /\.opf$/i.test(f.name) })
  const container = first['META-INF/container.xml'] ? utf8(first['META-INF/container.xml']) : ''
  const opfPath = /full-path\s*=\s*["']([^"']+)["']/.exec(container)?.[1] ?? Object.keys(first).find((n) => /\.opf$/i.test(n))
  const pkg = opfPath && first[opfPath] ? parseXhtml(utf8(first[opfPath])) : null
  if (!pkg || !opfPath) return null
  const parts = elementsOf(pkg)
  const spine = parts.find((e) => e.name === 'spine')
  const manifest = parts.find((e) => e.name === 'manifest')
  if (!spine || !manifest) return null
  const base = path.posix.dirname(opfPath)
  const hrefs = new Map<string, string>()
  for (const item of elementsOf(manifest)) {
    const { id, href } = item.attrs
    if (!id || !href) continue
    let name = href.split('#')[0]
    try {
      name = decodeURIComponent(name)
    } catch {
      // Kept as written.
    }
    hrefs.set(id, path.posix.normalize(path.posix.join(base === '.' ? '' : base, name)))
  }
  return { spineStep: (parts.indexOf(spine) + 1) * 2, chapters: elementsOf(spine).map((ref) => hrefs.get(ref.attrs.idref) ?? null) }
}

// The last few books and chapters read, so a reader that saves every few pages doesn't unpack the book each time.
const books = new Map<string, Book | null>()
const chapters = new Map<string, El | null>()
function keep<T>(cache: Map<string, T>, key: string, value: T, max: number): T {
  cache.delete(key)
  cache.set(key, value)
  if (cache.size > max) cache.delete(cache.keys().next().value!)
  return value
}

async function open(file: string): Promise<{ book: Book; chapter(i: number): Promise<El | null> } | null> {
  const info = await stat(file)
  const key = `${file}\n${info.size}\n${Math.floor(info.mtimeMs)}`
  let zip: Uint8Array | undefined
  const load = async () => (zip ??= await readFile(file))
  let book = books.get(key)
  if (book === undefined) book = keep(books, key, readBook(await load()), 50)
  if (!book) return null
  const chapter = async (i: number) => {
    const name = book.chapters[i]
    if (!name) return null
    const ck = `${key}\n${i}`
    const had = chapters.get(ck)
    if (had !== undefined) return had
    const out = unzipSync(await load(), { filter: (f) => f.name === name && f.originalSize <= MAX_CHAPTER })
    return keep(chapters, ck, out[name] ? parseXhtml(utf8(out[name])) : null, 8)
  }
  return { book, chapter }
}

/** The web and phone readers' position for a position KOReader sent, in the same EPUB file. Null when it can't be worked out. */
export async function cfiFromKoreader(file: string, position: string): Promise<string | null> {
  const parsed = parseKoreaderPath(position)
  if (!parsed) return null
  const epub = await open(file)
  const root = await epub?.chapter(parsed.spine)
  if (!epub || !root) return null
  const spot = spotFromKoreaderPath(root, parsed)
  return spot ? `epubcfi(/${epub.book.spineStep}/${(parsed.spine + 1) * 2}!${cfiSteps(root, spot)})` : null
}

/** KOReader's position for a position the web or phone reader saved, in the same EPUB file. Null when it can't be worked out. */
export async function koreaderFromCfi(file: string, cfi: string): Promise<string | null> {
  const parsed = parseCfi(cfi)
  if (!parsed) return null
  const epub = await open(file)
  const root = await epub?.chapter(parsed.spine)
  if (!epub || !root) return null
  return koreaderPath(root, spotFromCfi(root, parsed.steps), parsed.spine, epub.book.chapters.length)
}
