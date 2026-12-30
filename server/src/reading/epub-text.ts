import { readFileSync } from 'node:fs'
import path from 'node:path'
import { speakable, spokenWords, type SpokenWords } from '@biblionox/api-client'
import { unzipSync } from 'fflate'

export interface Chapter {
  title: string
  text: string
  /** Lines of the text that are headings, for the longer pause after them. */
  headings: string[]
  /** Front matter and reference lists, left out of a narration unless asked for. */
  skip: boolean
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', mdash: '—', ndash: '–', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', shy: '' }

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m
    }
    return NAMED[e.toLowerCase()] ?? m
  })
}

const attr = (tag: string, name: string) => new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(tag)?.slice(2, 4).find((v) => v !== undefined)

/** An alt text worth hearing: a few words about the picture, not a file name or "image 3". */
const describes = (alt: string) => /\s/.test(alt.trim()) && alt.trim().length >= 8 && !/\.(jpe?g|png|gif|svg|webp)\b/i.test(alt) && !/^(image|picture|photo|illustration|figure|graphic|cover)[\s\d]*$/i.test(alt.trim())

const sentence = (s: string) => (/[.!?…]$/.test(s) ? s : `${s}.`)

/**
 * Takes out what only makes sense on a page: page numbers and note markers go, and a table or a
 * picture is said in a few words (its caption or its description) or not at all.
 */
function forListening(body: string, words: SpokenWords | null): string {
  const bare = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  return (
    body
      .replace(/<(\w+)\b(?=[^>]*(?:epub:type\s*=\s*["'][^"']*pagebreak|role\s*=\s*["']doc-pagebreak|class\s*=\s*["'][^"']*\b(?:pagenum|page-?number|pageno)\b))[^>]*?(?:\/>|>[\s\S]*?<\/\1>)/gi, '')
      .replace(/<a\b(?=[^>]*(?:role\s*=\s*["']doc-noteref|class\s*=\s*["'][^"']*\b(?:noteref|footnote-?ref)\b))[^>]*>[\s\S]*?<\/a>/gi, '')
      // A raised number after a word or a full stop is a note; after a single letter or a digit, a power.
      .replace(/(?<=\p{L}{3}|[.,;:!?”"’)])<sup[^>]*>[\d,*†‡\s]{1,8}<\/sup>/gu, '')
      .replace(/<table\b([^>]*)>([\s\S]*?)<\/table>/gi, (all, attrs: string, inside: string) => {
        // A table used only to lay text out keeps its words.
        if (/role\s*=\s*["'](presentation|none)["']/i.test(attrs)) return all
        if (!words) return ''
        const caption = bare(/<caption\b[^>]*>([\s\S]*?)<\/caption>/i.exec(inside)?.[1] ?? '')
        return `<p>${caption ? sentence(`${words.tableNamed}: ${caption}`) : words.table}</p>`
      })
      .replace(/<img\b[^>]*>/gi, (tag) => {
        const alt = attr(tag, 'alt') ?? ''
        return words && describes(alt) ? `<p>${sentence(`${words.picture}: ${alt.trim()}`)}</p>` : ''
      })
  )
}

/** The readable text of an XHTML chapter: one paragraph per line, without notes markup or scripts. */
export function xhtmlText(xhtml: string, language?: string): { title: string | null; text: string; headings: string[] } {
  const whole = /<body[^>]*>([\s\S]*)<\/body>/i.exec(xhtml)?.[1] ?? xhtml
  // With a language, the text is meant to be spoken.
  const body = language ? forListening(whole, spokenWords(language)) : whole
  const heading = /<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i.exec(body)?.[1]
  const clean = (s: string) =>
    decodeEntities(s.replace(/<[^>]+>/g, ''))
      .replace(/[ \t\r\f\v\u00a0]+/g, ' ')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .join('\n')
  const text = body
    .replace(/<(script|style|svg|math)[\s\S]*?<\/\1>/gi, '')
    // Note references ("1", "*") would be read out in the middle of a sentence.
    .replace(/<a[^>]*epub:type\s*=\s*["'][^"']*noteref[^"']*["'][^>]*>[\s\S]*?<\/a>/gi, '')
    .replace(/<sup[^>]*>\s*<a[^>]*>[\s\S]*?<\/a>\s*<\/sup>/gi, '')
    .replace(/<(aside)[^>]*epub:type\s*=\s*["'][^"']*(footnote|endnote|rearnote)[^"']*["'][\s\S]*?<\/aside>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|blockquote|dt|dd|tr|section|figcaption|pre)>/gi, '\n')
  const headings = [...body.matchAll(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gi)].flatMap((m) => clean(m[1].replace(/<br\s*\/?>/gi, '\n')).split('\n'))
  const title = heading ? clean(heading).replace(/\n/g, ' ') || null : null
  if (!language) return { title, text: clean(text), headings: headings.filter(Boolean) }
  const said = new Set(headings.map((h) => speakable(h, language)).filter(Boolean))
  // A line that is only a number, outside a heading, is a page number left from a printed edition.
  const lines = speakable(clean(text), language)
    .split('\n')
    .filter((l) => said.has(l) || !/^[-–— ]*\d{1,4}[-–— ]*$/.test(l))
  return { title, text: lines.join('\n'), headings: [...said] }
}

/** The kinds of part (epub:type) nobody wants read out. A preface or an introduction is part of the book. */
const SKIPPED_TYPES = /\b(cover|titlepage|halftitlepage|copyright-page|toc|loi|lot|index|bibliography|endnotes|rearnotes|footnotes|glossary|colophon|acknowledgments|other-credits|contributors|errata|imprint)\b/

/** The same, told by the chapter's title, in the languages most books here come in. */
const SKIPPED_TITLES =
  /^(cover|title( page)?|half[- ]?title( page)?|copyright( page)?|imprint|colophon|(table of )?contents|list of (illustrations|figures|tables|maps)|also by( .*)?|(other )?books by( .*)?|praise( for .*)?|about the (author|authors|publisher|translator)|newsletter|credits|acknowledge?ments|(select(ed)? )?bibliography|references|works cited|notes|end ?notes|footnotes|(general )?index|glossary|further reading|portada|p[aá]gina de t[ií]tulo|cr[eé]ditos|derechos( de autor)?|[ií]ndice( .*)?|contenidos?|bibliograf[ií]a|referencias|notas|agradecimientos|glosario|sobre (el autor|la autora)|otros libros( .*)?)$/i

export const skippedByDefault = (title: string, type: string) => SKIPPED_TYPES.test(type) || SKIPPED_TITLES.test(title.trim().replace(/[.:]$/, ''))

/** What an XHTML document says it is: the epub:type of its body and of its first section. */
function typeOf(xhtml: string): string {
  const tags = [/<body\b[^>]*>/i.exec(xhtml)?.[0], /<(section|nav|div)\b[^>]*epub:type[^>]*>/i.exec(xhtml)?.[0]]
  return tags.map((t) => (t ? (attr(t, 'epub:type') ?? '') : '')).join(' ')
}

/** The book's chapters in reading order, ready to be spoken, with titles from the table of contents where it has them. */
export function epubChapters(file: string, language = 'en'): Chapter[] {
  const zip = unzipSync(readFileSync(file))
  const read = (name: string) => (zip[name] ? Buffer.from(zip[name]).toString('utf8') : null)
  const container = read('META-INF/container.xml') ?? ''
  const opfPath = /full-path\s*=\s*"([^"]+)"/.exec(container)?.[1] ?? Object.keys(zip).find((n) => n.endsWith('.opf'))
  const opf = opfPath ? read(opfPath) : null
  if (!opf || !opfPath) throw new Error('This EPUB has no package document')
  const base = path.posix.dirname(opfPath)
  const resolve = (href: string) => path.posix.normalize(path.posix.join(base === '.' ? '' : base, decodeURIComponent(href.split('#')[0])))

  const items = new Map<string, { href: string; type: string; props: string }>()
  for (const m of opf.matchAll(/<(?:opf:)?item\b[^>]*>/gi)) {
    const id = attr(m[0], 'id')
    const href = attr(m[0], 'href')
    if (id && href) items.set(id, { href: resolve(href), type: attr(m[0], 'media-type') ?? '', props: attr(m[0], 'properties') ?? '' })
  }

  // Titles from the EPUB 3 nav document, or the EPUB 2 NCX.
  const titles = new Map<string, string>()
  const nav = [...items.values()].find((i) => /\bnav\b/.test(i.props))
  const navDoc = nav ? read(nav.href) : null
  if (nav && navDoc) {
    const toc = /<nav[^>]*epub:type\s*=\s*["']toc["'][\s\S]*?<\/nav>/i.exec(navDoc)?.[0] ?? navDoc
    for (const a of toc.matchAll(/<a[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(nav.href), decodeURIComponent(a[1].split('#')[0])))
      const label = decodeEntities(a[2].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()
      if (label && !titles.has(target)) titles.set(target, label)
    }
  } else {
    const ncx = [...items.values()].find((i) => i.type === 'application/x-dtbncx+xml')
    const ncxDoc = ncx ? read(ncx.href) : null
    for (const p of ncxDoc?.matchAll(/<navPoint[\s\S]*?<text>([\s\S]*?)<\/text>[\s\S]*?<content[^>]*src\s*=\s*["']([^"']+)["']/gi) ?? []) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(ncx!.href), decodeURIComponent(p[2].split('#')[0])))
      if (!titles.has(target)) titles.set(target, decodeEntities(p[1]).trim())
    }
  }

  const chapters: Chapter[] = []
  for (const ref of opf.matchAll(/<(?:opf:)?itemref\b[^>]*>/gi)) {
    if (attr(ref[0], 'linear') === 'no') continue
    const item = items.get(attr(ref[0], 'idref') ?? '')
    if (!item || /\bnav\b/.test(item.props) || !/html/.test(item.type)) continue
    const doc = read(item.href)
    if (!doc) continue
    const { title, text, headings } = xhtmlText(doc, language)
    // Covers, title pages and blank pages have little or no text to read.
    if (text.replace(/\s/g, '').length < 2) continue
    const name = titles.get(item.href) ?? title ?? `Chapter ${chapters.length + 1}`
    chapters.push({ title: name, text, headings, skip: skippedByDefault(name, typeOf(doc)) })
  }
  return chapters
}

/**
 * Splits a chapter into pieces of at most `max` characters for a speech server, at sentence ends
 * where it can, so no piece starts or stops mid-sentence.
 */
export function chunkText(text: string, language: string, max = 1500): string[] {
  let segmenter: Intl.Segmenter
  try {
    segmenter = new Intl.Segmenter(language, { granularity: 'sentence' })
  } catch {
    segmenter = new Intl.Segmenter('en', { granularity: 'sentence' })
  }
  const chunks: string[] = []
  let current = ''
  const push = () => {
    if (current.trim()) chunks.push(current.trim())
    current = ''
  }
  for (const paragraph of text.split('\n')) {
    for (const { segment } of segmenter.segment(paragraph)) {
      let s = segment.trim()
      if (!s) continue
      // A run-on "sentence" longer than a piece is cut at spaces.
      while (s.length > max) {
        const cut = s.lastIndexOf(' ', max) > max / 2 ? s.lastIndexOf(' ', max) : max
        push()
        chunks.push(s.slice(0, cut).trim())
        s = s.slice(cut).trim()
      }
      if (current.length + s.length + 1 > max) push()
      current += (current ? ' ' : '') + s
    }
    // Paragraph ends are a good place for the voice to pause.
    if (current.length > max / 2) push()
    else if (current) current += '\n'
  }
  push()
  return chunks
}

/** How long the quiet after a spoken piece lasts, in milliseconds, by what ended there. */
export const PAUSE_MS = { turn: 150, sentence: 250, paragraph: 600, heading: 1200, chapter: 1500 }

export interface Piece {
  text: string
  /** Quiet to add after it. */
  pause: number
  /** Whose voice, when it isn't the narrator's. */
  voice?: string
}

/** Paragraphs shorter than this are spoken together, so a page of dialogue isn't a hundred requests. */
const SHORT = 80

/**
 * A chapter as the pieces a speech server is given, each ending at a paragraph, a heading or (in a
 * very long paragraph) a sentence, with the quiet that belongs after it.
 */
export function narrationPieces(chapter: { text: string; headings?: string[] }, language: string, max = 1500): Piece[] {
  const headings = new Set(chapter.headings)
  const out: Piece[] = []
  let short = ''
  const flush = () => {
    if (short) out.push({ text: short, pause: PAUSE_MS.paragraph })
    short = ''
  }
  for (const line of chapter.text.split('\n')) {
    const heading = headings.has(line)
    if (!heading && line.length < SHORT && short.length + line.length + 1 <= max) {
      short += (short ? '\n' : '') + line
      if (short.length >= SHORT) flush()
      continue
    }
    flush()
    const parts = chunkText(line, language, max)
    parts.forEach((text, i) => out.push({ text, pause: i < parts.length - 1 ? PAUSE_MS.sentence : heading ? PAUSE_MS.heading : PAUSE_MS.paragraph }))
  }
  flush()
  return out
}
