import { blocksOf, cleanHtml, plainText } from '../documents/markup.js'
import { packEpub, pagesOf, type EpubBook, type Entry } from '../documents/epub.js'

/** A stretch of a book's text, as loose HTML, with its name in the contents if it has one. */
export interface Stretch {
  html: string
  title?: string | null
}

const LONGEST = 250_000

/** Cuts blocks into pages by size alone. */
function bySize(blocks: string[]): string[][] {
  const out: string[][] = []
  let size = Infinity
  for (const b of blocks) {
    if (size > LONGEST) {
      out.push([])
      size = 0
    }
    out.at(-1)!.push(b)
    size += b.length
  }
  return out
}

/**
 * Makes an EPUB of loose HTML in reading order. Links to "#name" are pointed at whichever page the
 * place ended up on, and lose their link when it isn't in the book.
 */
export function epubOfHtml(book: Omit<EpubBook, 'pages'>, stretches: Stretch[]): Uint8Array {
  const pictures = new Set(book.images?.keys())
  const pages: { title: string | null; blocks: string[] }[] = []
  for (const s of stretches) {
    const blocks = blocksOf(cleanHtml(s.html, pictures, true))
    if (!blocks.length) continue
    const title = s.title ? plainText(s.title) : ''
    if (title) pages.push(...bySize(blocks).map((b, i) => ({ title: i ? null : title, blocks: b })))
    else pages.push(...pagesOf(blocks))
  }
  if (!pages.length) throw new Error('There is no text in the book')
  const named = pages.map((p, i) => ({ ...p, href: `page-${i + 1}.xhtml` }))
  const where = new Map<string, string>()
  for (const p of named) for (const b of p.blocks) for (const m of b.matchAll(/<span id="([^"]*)">/g)) if (!where.has(m[1])) where.set(m[1], p.href)
  const used = new Set<string>()
  for (const p of named)
    p.blocks = p.blocks.map((b) =>
      b.replace(/<a href="#([^"]*)">([\s\S]*?)<\/a>/g, (_all, name: string, words: string) => {
        const page = where.get(name)
        if (!page) return words
        used.add(name)
        return `<a href="${page}#${name}">${words}</a>`
      })
    )
  // Marks nothing leads to are only clutter, and two with one name would make the page faulty.
  for (const p of named) {
    const seen = new Set<string>()
    p.blocks = p.blocks.map((b) => b.replace(/<span id="([^"]*)"><\/span>/g, (all, name: string) => (used.has(name) && where.get(name) === p.href && !seen.has(name) ? (seen.add(name), all) : '')))
  }
  const contents: Entry[] | undefined = book.contents
  return packEpub({ ...book, contents, pages: named })
}
