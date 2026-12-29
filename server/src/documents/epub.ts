/**
 * Makes an EPUB from a document (plain text, Markdown, a web page, Word, OpenDocument or Rich
 * Text), so it opens in the same readers as any other book.
 */
import { createHash } from 'node:crypto'
import { readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { strToU8, zipSync, type Zippable } from 'fflate'
import { DOCUMENT_EXT, extensionOf } from '../library/media-types.js'
import { blocksOf, cleanHtml, decodeEntities, esc, plainText } from './markup.js'
import { fromDocx, fromOdt } from './office.js'
import { fromRtf } from './rtf.js'
import { decodeBytes, fromMarkdown, fromText, type Source } from './text.js'

const LARGEST = 100 * 1024 * 1024
/** A page longer than this is cut in two: readers lay out a whole page at a time. */
const LONGEST_PAGE = 250_000
const IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }

function read(ext: string, data: Uint8Array): Source {
  if (ext === 'docx') return fromDocx(data)
  if (ext === 'odt') return fromOdt(data)
  if (ext === 'rtf') return fromRtf(data)
  const text = decodeBytes(data)
  if (ext === 'md') return fromMarkdown(text)
  if (ext === 'txt') return fromText(text)
  const title = /<title\b[^>]*>([^<]*)/i.exec(text)?.[1]
  return { html: text, title: title && decodeEntities(title).replace(/\s+/g, ' ').trim() }
}

export interface Page {
  title: string | null
  blocks: string[]
}

/** Starts a page at each chapter: the largest headings of which there is more than one. */
export function pagesOf(blocks: string[]): Page[] {
  const levelOf = (b: string) => Number(/^<h([1-6])>/.exec(b)?.[1] ?? 9)
  const split = [1, 2, 3].find((l) => blocks.filter((b) => levelOf(b) <= l).length > 1) ?? 1
  const pages: Page[] = []
  let size = 0
  for (const b of blocks) {
    const heading = levelOf(b) <= split
    if (!pages.length || heading || size > LONGEST_PAGE) {
      pages.push({ title: heading ? plainText(b) || null : null, blocks: [] })
      size = 0
    }
    pages.at(-1)!.blocks.push(b)
    size += b.length
  }
  return pages
}

const page = (title: string, body: string, extra = '') =>
  strToU8(`<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml"${extra}>\n<head><title>${esc(title)}</title></head>\n<body>\n${body}\n</body>\n</html>\n`)

export interface EpubBook {
  /** Stays the same for the life of the book. */
  id: string
  title: string
  author?: string
  language?: string
  description?: string
  publisher?: string
  /** The web page the text came from. */
  source?: string
  /** When it was published, as YYYY-MM-DD. */
  date?: string
  modified: Date
  pages: { href: string; title: string | null; blocks: string[] }[]
  /** Pictures by their address in the book. */
  images?: ReadonlyMap<string, Uint8Array>
  /** Which of the pictures is the cover. */
  cover?: string
}

/** Packs cleaned pages into an EPUB. */
export function packEpub(book: EpubBook): Uint8Array {
  const { title, pages } = book
  const images = book.images ?? new Map<string, Uint8Array>()
  const contents = pages.filter((p, i) => p.title || !i)
  const optional = (name: string, value: string | undefined) => (value ? `<dc:${name}>${esc(value)}</dc:${name}>` : '')
  const cover = book.cover && images.has(book.cover) ? book.cover : undefined
  const out: Zippable = {
    // First and not compressed: that is how a file is known to be an EPUB.
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8('<?xml version="1.0"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    'OEBPS/content.opf': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?>\n<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">\n<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:biblionox:${book.id}</dc:identifier><dc:title>${esc(title)}</dc:title>${optional('creator', book.author)}<dc:language>${esc(book.language || 'und')}</dc:language>${optional('description', book.description)}${optional('publisher', book.publisher)}${optional('date', book.date)}${optional('source', book.source)}<meta property="dcterms:modified">${book.modified.toISOString().slice(0, 19)}Z</meta></metadata>\n` +
        `<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${pages.map((p, i) => `<item id="p${i + 1}" href="${p.href}" media-type="application/xhtml+xml"/>`).join('')}${[...images.keys()].map((n, i) => `<item id="i${i + 1}" href="${n}" media-type="${IMAGE_TYPES[extensionOf(n)]}"${n === cover ? ' properties="cover-image"' : ''}/>`).join('')}</manifest>\n` +
        `<spine>${pages.map((_, i) => `<itemref idref="p${i + 1}"/>`).join('')}</spine>\n</package>\n`
    ),
    'OEBPS/nav.xhtml': page(title, `<nav epub:type="toc"><ol>${contents.map((p) => `<li><a href="${p.href}">${esc(p.title ?? title)}</a></li>`).join('')}</ol></nav>`, ' xmlns:epub="http://www.idpf.org/2007/ops"')
  }
  for (const p of pages) out[`OEBPS/${p.href}`] = page(p.title ?? title, p.blocks.join('\n'))
  for (const [name, bytes] of images) out[`OEBPS/${name}`] = [bytes, { level: 0 }]
  return zipSync(out)
}

export function documentEpub(file: string): Uint8Array {
  const ext = extensionOf(file)
  if (!DOCUMENT_EXT.includes(ext)) throw new Error('This kind of file is not turned into a book')
  if (statSync(file).size > LARGEST) throw new Error('The document could not be read: it is too big')
  const data = readFileSync(file)
  let source: Source
  try {
    source = read(ext, data)
  } catch (e) {
    throw new Error(`The document could not be read: ${(e as Error).message}`, { cause: e })
  }
  const images = source.images ?? new Map<string, Uint8Array>()
  const pages = pagesOf(blocksOf(cleanHtml(source.html, new Set(images.keys()))))
  if (!pages.length) throw new Error('The document could not be read: there is no text in it')
  return packEpub({
    id: createHash('sha256').update(data).digest('hex').slice(0, 32),
    title: source.title || path.basename(file, path.extname(file)),
    author: source.author,
    modified: statSync(file).mtime,
    pages: pages.map((p, i) => ({ ...p, href: `page-${i + 1}.xhtml` })),
    images
  })
}

/** The same, written to a file. Written beside it first, so a reader never sees half a book. */
export function writeDocumentEpub(source: string, target: string): void {
  const temp = `${target}.${process.pid}.part`
  writeFileSync(temp, documentEpub(source))
  renameSync(temp, target)
}
