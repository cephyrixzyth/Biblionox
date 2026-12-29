import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { XMLParser } from 'fast-xml-parser'
import { strFromU8, unzipSync } from 'fflate'
import { isDocument, readableEpub } from '../documents/cache.js'
import { offload } from '../jobs/offload.js'
import { DOCUMENT_EXT } from '../library/media-types.js'

/** Lower case without accents, with runs of space made one, so a plain LIKE matches on every database. */
export function normalise(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
}

export interface Section {
  /** Where the section lives inside the book, such as an EPUB spine item. */
  href: string | null
  chapter: string | null
  text: string
}

export interface Passage extends Section {
  seq: number
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' }

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ''
    }
    return ENTITIES[e.toLowerCase()] ?? m
  })
}

/** The readable text of an (X)HTML document, with paragraphs on their own lines. */
export function htmlToText(html: string): { text: string; heading: string | null } {
  const body = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, ' ')
  const h = /<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/i.exec(body)
  const heading = h ? decode(h[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim() || null : null
  const text = decode(
    body
      .replace(/<(br|hr)\b[^>]*>/gi, '\n')
      .replace(/<\/(p|div|h[1-6]|li|tr|blockquote|section|article|dd|dt|pre)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .split('\n')
    .map((l) => l.replace(/[ \t\r\f\v\u00a0]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
  return { text, heading }
}

const xml = () => new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', parseTagValue: false, trimValues: true, removeNSPrefix: true })
const list = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v])

/** The same, from a file. Unpacks the whole book, so it is run on the helper thread (see offload). */
export function epubSectionsOf(file: string): Section[] {
  return epubSections(new Uint8Array(readFileSync(file)))
}

/** An EPUB's sections in reading order. */
export function epubSections(data: Uint8Array): Section[] {
  const files = unzipSync(data, { filter: (f) => !/\.(jpe?g|png|gif|webp|svg|ttf|otf|woff2?|mp3|mp4|m4a)$/i.test(f.name) })
  const container = files['META-INF/container.xml']
  if (!container) throw new Error('Not an EPUB: no container.xml')
  const rootfiles = list(xml().parse(strFromU8(container))?.container?.rootfiles?.rootfile) as { 'full-path'?: string }[]
  const opfPath = rootfiles[0]?.['full-path']
  if (!opfPath || !files[opfPath]) throw new Error('Not an EPUB: no package document')
  const opf = xml().parse(strFromU8(files[opfPath]))?.package
  const base = path.posix.dirname(opfPath)
  const manifest = new Map<string, { href: string; type: string }>()
  for (const item of list(opf?.manifest?.item) as { id: string; href: string; 'media-type': string }[]) manifest.set(item.id, { href: item.href, type: item['media-type'] })
  const out: Section[] = []
  for (const ref of list(opf?.spine?.itemref) as { idref: string; linear?: string }[]) {
    const item = manifest.get(ref.idref)
    if (!item || !/html/.test(item.type)) continue
    const href = decodeURIComponent(item.href)
    const full = base === '.' ? href : path.posix.join(base, href)
    const raw = files[full]
    if (!raw) continue
    const { text, heading } = htmlToText(strFromU8(raw))
    if (text) out.push({ href: item.href, chapter: heading, text })
  }
  return out
}

/** A FictionBook's sections. */
export function fb2Sections(source: string): Section[] {
  const out: Section[] = []
  const bodies = source.match(/<body\b[\s\S]*?<\/body>/gi) ?? []
  for (const b of bodies.slice(0, 1)) {
    const sections = b.split(/<section\b[^>]*>/i).slice(1)
    sections.forEach((s, i) => {
      const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(s)
      const { text } = htmlToText(s)
      if (text) out.push({ href: `section-${i + 1}`, chapter: title ? htmlToText(title[1]).text.replace(/\n/g, ' ') || null : null, text })
    })
    if (!sections.length) {
      const { text } = htmlToText(b)
      if (text) out.push({ href: null, chapter: null, text })
    }
  }
  return out
}

export const TEXT_FORMATS = ['epub', 'kepub', 'fb2', ...DOCUMENT_EXT]
export const extOf = (p: string) => {
  const name = p.toLowerCase()
  if (name.endsWith('.kepub.epub')) return 'kepub'
  return name.split('.').pop() ?? ''
}

/** A text file's contents: UTF-16 when its first bytes say so (old Windows editors), otherwise UTF-8. */
function decodeText(data: Uint8Array): string {
  const encoding = data[0] === 0xff && data[1] === 0xfe ? 'utf-16le' : data[0] === 0xfe && data[1] === 0xff ? 'utf-16be' : 'utf-8'
  return new TextDecoder(encoding).decode(data)
}

/** Text without the characters a database may refuse: NUL and other control characters, and halves of surrogate pairs. */
const storable = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]|\p{Surrogate}/gu, '') // eslint-disable-line no-control-regex

/** Reads a book file's text, section by section. */
export async function readSections(file: string): Promise<Section[]> {
  const ext = extOf(file)
  if (ext === 'epub' || ext === 'kepub') return offload<Section[]>('search/text', 'epubSectionsOf', [file])
  // Read from the book the reader opens, so a match leads to the right chapter.
  if (isDocument(file)) return offload<Section[]>('search/text', 'epubSectionsOf', [await readableEpub(file)])
  const source = decodeText(await readFile(file))
  if (ext === 'fb2') return fb2Sections(source)
  return source.trim() ? [{ href: null, chapter: null, text: source.replace(/\r\n?/g, '\n') }] : []
}

/** About this many characters per stored passage: long enough for a phrase, short enough for a snippet. */
const PASSAGE = 1200

/** Splits sections into passages, at paragraph or sentence ends where it can. */
export function toPassages(sections: Section[], size = PASSAGE): Passage[] {
  const out: Passage[] = []
  for (const s of sections) {
    const href = s.href && storable(s.href)
    const chapter = s.chapter && storable(s.chapter)
    let rest = storable(s.text).trim()
    while (rest) {
      let cut = rest.length
      if (rest.length > size * 1.3) {
        const window = rest.slice(0, size * 1.3)
        const para = window.lastIndexOf('\n', size * 1.3)
        const sentence = Math.max(window.lastIndexOf('. ', size * 1.3), window.lastIndexOf('! '), window.lastIndexOf('? '))
        cut = para > size * 0.5 ? para + 1 : sentence > size * 0.5 ? sentence + 2 : window.lastIndexOf(' ') > size * 0.5 ? window.lastIndexOf(' ') + 1 : size
      }
      out.push({ href, chapter, text: rest.slice(0, cut).trim(), seq: out.length })
      rest = rest.slice(cut).trim()
    }
  }
  return out.filter((p) => p.text)
}

/** A short piece of text around the first match of the query's words, split so the match can be marked. */
export function snippet(text: string, terms: string[], width = 180): { before: string; match: string; after: string } {
  const flat = text.replace(/\s+/g, ' ')
  // Fold one character at a time, remembering where each folded character came from.
  let norm = ''
  const from: number[] = []
  for (let i = 0; i < flat.length; ) {
    const cp = flat.codePointAt(i)!
    const ch = String.fromCodePoint(cp)
    const folded = normalise(ch) || (ch === ' ' ? ' ' : '')
    for (let k = 0; k < folded.length; k++) from.push(i)
    norm += folded
    i += ch.length
  }
  let at = -1
  let len = 0
  for (const t of terms) {
    const i = norm.indexOf(t)
    if (i >= 0 && (at < 0 || i < at)) {
      at = i
      len = t.length
    }
  }
  if (at < 0) return { before: flat.slice(0, width) + (flat.length > width ? '…' : ''), match: '', after: '' }
  const s0 = from[at]
  const s1 = at + len < from.length ? from[at + len] : flat.length
  const start = Math.max(0, s0 - Math.floor(width / 2))
  const end = Math.min(flat.length, s1 + Math.floor(width / 2))
  return {
    before: (start > 0 ? '…' : '') + flat.slice(start, s0).trimStart(),
    match: flat.slice(s0, s1),
    after: flat.slice(s1, end).trimEnd() + (end < flat.length ? '…' : '')
  }
}

/** The words of a query, normalised, longest first, at most six. */
export function queryTerms(q: string): string[] {
  const quoted = [...q.matchAll(/"([^"]{2,})"/g)].map((m) => normalise(m[1]))
  const loose = normalise(q.replace(/"[^"]*"/g, ' '))
    .split(' ')
    .filter((w) => w.length >= 2)
  return [...new Set([...quoted, ...loose].map((t) => t.replace(/[%_\\]/g, '')).filter(Boolean))].sort((a, b) => b.length - a.length).slice(0, 6)
}
