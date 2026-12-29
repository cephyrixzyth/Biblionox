import { readFileSync } from 'node:fs'
import path from 'node:path'
import { XMLParser } from 'fast-xml-parser'
import { strFromU8, unzipSync } from 'fflate'
import { blocksOf, cleanHtml, decodeEntities } from '../documents/markup.js'
import { packMobi } from './mobi-write.js'

/** An EPUB read for turning into something else. */

export interface OpenEpub {
  title: string
  authors: string[]
  language?: string
  publisher?: string
  description?: string
  date?: string
  isbn?: string
  subjects: string[]
  /** Pages in reading order, by their full place in the file. */
  pages: { href: string; html: string }[]
  contents: { title: string; href: string; level: number }[]
  files: Record<string, Uint8Array>
  cover?: string
}

const MOST = 600 * 1024 * 1024
const xml = () => new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', removeNSPrefix: true, parseTagValue: false, parseAttributeValue: false, htmlEntities: true })
const list = <T>(v: T | T[] | undefined): T[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v])
type El = Record<string, unknown>
const words = (v: unknown): string => (typeof v === 'object' && v ? String((v as El)['#text'] ?? '') : String(v ?? '')).replace(/\s+/g, ' ').trim()

/** A link in one page of the book, as the full place it leads to. */
export function placeOf(from: string, href: string): string {
  const [file, mark] = href.split('#')
  let name = file
  try {
    name = decodeURIComponent(file)
  } catch {
    // Not written the way an address should be; taken as it is.
  }
  return (name ? path.posix.normalize(path.posix.join(path.posix.dirname(from), name)) : from) + (mark ? `#${mark}` : '')
}

function navEntries(html: string, at: string): OpenEpub['contents'] {
  const nav = [...html.matchAll(/<nav\b[^>]*>([\s\S]*?)<\/nav>/gi)].find((m) => /type\s*=\s*["'][^"']*\btoc\b/i.test(m[0])) ?? /<nav\b[^>]*>([\s\S]*?)<\/nav>/i.exec(html)
  const out: OpenEpub['contents'] = []
  let level = 0
  for (const m of (nav?.[1] ?? '').matchAll(/<(\/?)ol\b[^>]*>|<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    if (m[3] === undefined) level += m[1] ? -1 : 1
    else {
      const href = /href\s*=\s*["']([^"']*)["']/i.exec(m[2])?.[1]
      const title = m[3].replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim()
      if (href && title) out.push({ title, href: placeOf(at, href), level: Math.max(0, level - 1) })
    }
  }
  return out
}

export function openEpub(data: Uint8Array): OpenEpub {
  let total = 0
  const files = unzipSync(data, {
    filter: (f) => {
      total += f.originalSize
      if (total > MOST) throw new Error('The book is too big to convert')
      return !/\.(mp3|mp4|m4a|ogg|webm|ttf|otf|woff2?)$/i.test(f.name)
    }
  })
  const container = files['META-INF/container.xml']
  const root = container && list((xml().parse(strFromU8(container)) as { container?: { rootfiles?: { rootfile?: El | El[] } } }).container?.rootfiles?.rootfile)[0]
  const opfAt = root && String(root['@full-path'] ?? '')
  if (!opfAt || !files[opfAt]) throw new Error('The EPUB is damaged')
  if (files['META-INF/encryption.xml'] && files['META-INF/rights.xml']) throw new Error("This EPUB is locked, so it can't be converted")
  const opf = (xml().parse(strFromU8(files[opfAt])) as { package?: El }).package as { metadata?: El; manifest?: { item?: El | El[] }; spine?: El & { itemref?: El | El[] } } | undefined
  const meta = opf?.metadata ?? {}
  const manifest = new Map(list(opf?.manifest?.item).map((i) => [String(i['@id']), { href: placeOf(opfAt, String(i['@href'] ?? '')), type: String(i['@media-type'] ?? ''), properties: String(i['@properties'] ?? '') }]))
  const pages = list(opf?.spine?.itemref)
    .map((r) => manifest.get(String(r['@idref'])))
    .filter((i): i is NonNullable<typeof i> => !!i && /html/.test(i.type) && !!files[i.href])
    .map((i) => ({ href: i.href, html: strFromU8(files[i.href]) }))
  if (!pages.length) throw new Error('There is no text in the book')

  let contents: OpenEpub['contents'] = []
  const nav = [...manifest.values()].find((i) => /\bnav\b/.test(i.properties))
  if (nav && files[nav.href]) contents = navEntries(strFromU8(files[nav.href]), nav.href)
  const ncx = manifest.get(String(opf?.spine?.['@toc'] ?? '')) ?? [...manifest.values()].find((i) => /ncx/.test(i.type))
  if (!contents.length && ncx && files[ncx.href]) {
    const walk = (points: El[], level: number) => {
      for (const p of points) {
        const title = words((p.navLabel as El | undefined)?.text)
        const src = (p.content as El | undefined)?.['@src']
        if (title && src) contents.push({ title, href: placeOf(ncx.href, String(src)), level })
        walk(list(p.navPoint as El | El[] | undefined), level + 1)
      }
    }
    walk(list((xml().parse(strFromU8(files[ncx.href])) as { ncx?: { navMap?: { navPoint?: El | El[] } } }).ncx?.navMap?.navPoint), 0)
  }

  const named = list(meta.meta as El | El[]).find((m) => m['@name'] === 'cover')
  const cover = [...manifest.values()].find((i) => /\bcover-image\b/.test(i.properties)) ?? (named && manifest.get(String(named['@content'])))
  const first = (name: string) => words(list(meta[name] as unknown[] | undefined)[0]) || undefined
  return {
    title: first('title') ?? 'Book',
    authors: list(meta.creator as unknown[]).map(words).filter(Boolean),
    language: first('language'),
    publisher: first('publisher'),
    description: first('description'),
    date: first('date'),
    isbn: list(meta.identifier as unknown[]).map((i) => words(i).replace(/^urn:isbn:|[\s-]/gi, '')).find((i) => /^(97[89]\d{10}|\d{9}[\dXx])$/.test(i)),
    subjects: list(meta.subject as unknown[]).map(words).filter(Boolean),
    pages,
    contents,
    files,
    cover: cover && files[cover.href] ? cover.href : undefined
  }
}

export const epubMobi = (file: string): Uint8Array => packMobi(openEpub(new Uint8Array(readFileSync(file))))

/** The words of an EPUB, with an empty line between paragraphs and two between chapters. */
export function epubText(file: string): Uint8Array {
  const book = openEpub(new Uint8Array(readFileSync(file)))
  const words = (block: string) =>
    decodeEntities(
      block
        .replace(/\s+/g, ' ')
        .replace(/<br\/>|<\/(li|tr|dt|dd|caption|figcaption|p|h\d)>/g, '\n')
        .replace(/<\/t[dh]>/g, '\t')
        .replace(/<[^>]+>/g, '')
    )
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .join('\n')
  const chapters = book.pages
    .map((p) => blocksOf(cleanHtml(/<body\b[^>]*>([\s\S]*)/i.exec(p.html)?.[1] ?? p.html)).map(words).filter(Boolean).join('\n\n'))
    .filter(Boolean)
  if (!chapters.length) throw new Error('There is no text in the book')
  return new TextEncoder().encode(`${chapters.join('\n\n\n')}\n`)
}
