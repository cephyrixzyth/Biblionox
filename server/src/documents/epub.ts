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
  /** In place of `author`, when there can be more than one. */
  authors?: string[]
  isbn?: string
  subjects?: string[]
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
  /** The contents, when the book has its own; otherwise they are made from the pages' titles. */
  contents?: Entry[]
}

/** A name in the contents, with what is under it. */
export interface Entry {
  title: string
  href: string
  children?: Entry[]
}

/** Any file inside an EPUB, named by its place beside the package file. */
export interface Item {
  href: string
  type: string
  data: Uint8Array
  /** Its place in the reading order counts: these are read one after another. */
  page?: boolean
  properties?: string
}

export type EpubDetails = Pick<EpubBook, 'id' | 'title' | 'language' | 'description' | 'publisher' | 'source' | 'date' | 'modified'> & {
  authors: string[]
  isbn?: string
  subjects?: string[]
  /** Pages turn from right to left. */
  rightToLeft?: boolean
}

const navList = (entries: Entry[]): string => `<ol>${entries.map((e) => `<li><a href="${esc(e.href)}">${esc(e.title)}</a>${e.children?.length ? navList(e.children) : ''}</li>`).join('')}</ol>`

/** Packs finished files into an EPUB: writes its package file and its contents. */
export function packItems(book: EpubDetails, items: Item[], contents: Entry[]): Uint8Array {
  const { title } = book
  const optional = (name: string, value: string | undefined) => (value ? `<dc:${name}>${esc(value)}</dc:${name}>` : '')
  const manifest = items.map((it, i) => `<item id="i${i + 1}" href="${esc(it.href)}" media-type="${it.type}"${it.properties ? ` properties="${it.properties}"` : ''}/>`).join('')
  const spine = items.map((it, i) => (it.page ? `<itemref idref="i${i + 1}"/>` : '')).join('')
  const out: Zippable = {
    // First and not compressed: that is how a file is known to be an EPUB.
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8('<?xml version="1.0"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    'OEBPS/content.opf': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?>\n<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">\n<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:biblionox:${book.id}</dc:identifier>${optional('identifier', book.isbn && `urn:isbn:${book.isbn}`)}<dc:title>${esc(title)}</dc:title>${book.authors.map((a) => optional('creator', a)).join('')}<dc:language>${esc(book.language || 'und')}</dc:language>${optional('description', book.description)}${optional('publisher', book.publisher)}${optional('date', book.date)}${optional('source', book.source)}${(book.subjects ?? []).map((s) => optional('subject', s)).join('')}<meta property="dcterms:modified">${book.modified.toISOString().slice(0, 19)}Z</meta></metadata>\n` +
        `<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${manifest}</manifest>\n` +
        `<spine${book.rightToLeft ? ' page-progression-direction="rtl"' : ''}>${spine}</spine>\n</package>\n`
    ),
    'OEBPS/nav.xhtml': page(title, `<nav epub:type="toc">${navList(contents)}</nav>`, ' xmlns:epub="http://www.idpf.org/2007/ops"')
  }
  // Pictures are packed small already.
  for (const it of items) out[`OEBPS/${it.href}`] = /^image\/(?!svg)/.test(it.type) ? [it.data, { level: 0 }] : it.data
  return zipSync(out)
}

/** Packs cleaned pages into an EPUB. */
export function packEpub(book: EpubBook): Uint8Array {
  const { title, pages } = book
  const images = book.images ?? new Map<string, Uint8Array>()
  const items: Item[] = [
    ...pages.map((p) => ({ href: p.href, type: 'application/xhtml+xml', data: page(p.title ?? title, p.blocks.join('\n')), page: true })),
    ...[...images].map(([name, data]) => ({ href: name, type: IMAGE_TYPES[extensionOf(name)], data, properties: name === book.cover ? 'cover-image' : undefined }))
  ]
  const contents = book.contents ?? pages.filter((p, i) => p.title || !i).map((p) => ({ title: p.title ?? title, href: p.href }))
  return packItems({ ...book, authors: book.authors ?? (book.author ? [book.author] : []) }, items, contents)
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
