import type { Annotation } from '../model/annotations.js'

interface Book {
  title: string
  author: string
  items: Annotation[]
}

function group(rows: Annotation[], titles: Map<string, { title: string; author: string }>): Book[] {
  const books = new Map<string, Book>()
  for (const a of rows) {
    const work = a.get('workId') ? titles.get(a.get('workId') as string) : undefined
    const title = work?.title ?? (a.get('bookTitle') as string) ?? 'Untitled'
    const author = work?.author ?? (a.get('bookAuthor') as string) ?? ''
    const k = `${title}\u0000${author}`
    if (!books.has(k)) books.set(k, { title, author, items: [] })
    books.get(k)!.items.push(a)
  }
  return [...books.values()].sort((x, y) => x.title.localeCompare(y.title))
}

const where = (a: Annotation) => [a.get('chapter'), a.get('locator')].filter(Boolean).join(' · ')

/** One Markdown document, a section per book. */
export function toMarkdown(rows: Annotation[], titles: Map<string, { title: string; author: string }>): string {
  const out: string[] = []
  for (const book of group(rows, titles)) {
    out.push(`## ${book.title}`)
    if (book.author) out.push(`*${book.author}*`)
    out.push('')
    for (const a of book.items) {
      const text = a.get('text') as string | null
      const note = a.get('note') as string | null
      if (text) out.push(text.split('\n').map((l) => `> ${l}`).join('\n'))
      if (note) out.push(`${text ? '\n' : ''}**Note:** ${note}`)
      if (!text && !note) out.push(a.get('kind') === 'drawing' ? 'Drawing' : 'Bookmark')
      const w = where(a)
      if (w) out.push(`\n<sub>${w}</sub>`)
      out.push('')
    }
  }
  return out.join('\n').trim() + '\n'
}

const csvCell = (v: unknown) => {
  const s = v == null ? '' : String(v)
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

const stamp = (d: Date) => d.toISOString().replace('T', ' ').slice(0, 19)

/** CSV in the column layout Readwise accepts for uploads. Bookmarks have no text, so they're left out. */
export function toReadwiseCsv(rows: Annotation[], titles: Map<string, { title: string; author: string }>): string {
  const lines = [['Highlight', 'Title', 'Author', 'URL', 'Note', 'Location', 'Location Type', 'Date'].join(',')]
  for (const book of group(rows, titles)) {
    for (const a of book.items) {
      const text = (a.get('text') as string | null) ?? (a.get('note') as string | null)
      if (!text) continue
      const loc = (a.get('locator') as string | null) ?? ''
      const m = /^(page|location):(\d+)/.exec(loc)
      lines.push(
        [
          text,
          book.title,
          book.author,
          '',
          a.get('text') ? a.get('note') : '',
          m ? m[2] : '',
          m ? m[1] : '',
          stamp(new Date(a.get('createdAt') as Date))
        ]
          .map(csvCell)
          .join(',')
      )
    }
  }
  return lines.join('\n') + '\n'
}
