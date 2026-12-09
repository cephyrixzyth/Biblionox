import { createHash } from 'node:crypto'
import sqlite3 from 'sqlite3'
import type { AnnotationKind } from '../model/annotations.js'
import { findWorkByTitle, upsertAnnotation } from '../library/annotations.js'

/** One annotation as read from an outside file, before it's linked to a work. */
export interface ImportedAnnotation {
  source: string
  externalKey: string
  kind: AnnotationKind
  bookTitle: string
  bookAuthor?: string
  text?: string
  note?: string
  locator?: string
  chapter?: string
  color?: string
  createdAt?: Date
}

const key = (...parts: (string | number | undefined)[]) =>
  createHash('sha256')
    .update(parts.map((p) => String(p ?? '')).join('\u0000'))
    .digest('hex')
    .slice(0, 40)

const validDate = (d: Date) => (Number.isNaN(d.getTime()) ? undefined : d)

/**
 * Reads a Kindle "My Clippings.txt" file. Notes are folded into the highlight they were made on
 * when both share a location; a note on its own stays a note.
 */
export function parseKindleClippings(raw: string): ImportedAnnotation[] {
  const out: ImportedAnnotation[] = []
  const entries = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/^==========\s*$/m)
  const pendingNotes: ImportedAnnotation[] = []
  for (const entry of entries) {
    const lines = entry.split('\n').map((l) => l.replace(/^\uFEFF/, ''))
    while (lines.length && !lines[0].trim()) lines.shift()
    if (lines.length < 2) continue
    const head = lines[0].trim()
    const meta = lines[1].trim()
    const body = lines.slice(2).join('\n').trim()
    const m = /^(.*?)\s*\(([^()]*)\)\s*$/.exec(head)
    const bookTitle = (m ? m[1] : head).trim()
    const bookAuthor = m ? m[2].trim() : undefined
    const kindWord = /\b(highlight|note|bookmark)\b/i.exec(meta)?.[1]?.toLowerCase() ?? 'highlight'
    const kind = kindWord as AnnotationKind
    const page = /\bpage\s+([\w-]+)/i.exec(meta)?.[1]
    const location = /\blocation\s+([\d-]+)/i.exec(meta)?.[1]
    const added = /added on\s+(?:\w+,\s*)?(.+)$/i.exec(meta)?.[1]
    const locator = location ? `location:${location}` : page ? `page:${page}` : undefined
    const record: ImportedAnnotation = {
      source: 'kindle-clippings',
      externalKey: key('kindle', bookTitle, kind, locator, body),
      kind,
      bookTitle,
      bookAuthor,
      locator,
      createdAt: added ? validDate(new Date(added)) : undefined
    }
    if (kind === 'note') {
      record.note = body
      pendingNotes.push(record)
    } else {
      if (kind === 'highlight') record.text = body
      out.push(record)
    }
  }
  for (const n of pendingNotes) {
    const end = n.locator?.split('-').pop()?.replace(/^\D+/, '')
    const target = out.find(
      (h) => h.kind === 'highlight' && h.bookTitle === n.bookTitle && !h.note && h.locator && h.locator.split('-').pop()?.replace(/^\D+/, '') === end
    )
    if (target) target.note = n.note
    else out.push(n)
  }
  return out
}

interface KoreaderEntry {
  text?: string
  note?: string
  chapter?: string
  page?: number | string
  pos0?: string
  time?: number
  sort?: string
  color?: string
  drawer?: string
}
interface KoreaderBook {
  title?: string
  author?: string
  entries?: KoreaderEntry[]
}

/** Reads a KOReader highlight export in JSON: one book, a list of books, or { documents: [...] }. */
export function parseKoreaderJson(data: unknown): ImportedAnnotation[] {
  const books: KoreaderBook[] = Array.isArray(data)
    ? (data as KoreaderBook[])
    : data && typeof data === 'object' && Array.isArray((data as { documents?: unknown }).documents)
      ? ((data as { documents: KoreaderBook[] }).documents)
      : [data as KoreaderBook]
  const out: ImportedAnnotation[] = []
  for (const book of books) {
    if (!book?.title || !Array.isArray(book.entries)) continue
    for (const e of book.entries) {
      const kind: AnnotationKind = e.sort === 'bookmark' ? 'bookmark' : e.text ? 'highlight' : 'note'
      const locator = e.pos0 ?? (e.page != null ? `page:${e.page}` : undefined)
      out.push({
        source: 'koreader',
        externalKey: key('koreader', book.title, locator, e.time, e.text),
        kind,
        bookTitle: book.title,
        bookAuthor: book.author,
        text: e.text,
        note: e.note,
        chapter: e.chapter,
        color: e.color,
        locator,
        createdAt: e.time ? validDate(new Date(e.time * 1000)) : undefined
      })
    }
  }
  return out
}

/** Reads highlights, notes and bookmarks from a Kobo e-reader's database file, read-only. */
export async function readKoboDatabase(file: string): Promise<ImportedAnnotation[]> {
  const db = await new Promise<sqlite3.Database>((resolve, reject) => {
    const d = new sqlite3.Database(file, sqlite3.OPEN_READONLY, (err) => (err ? reject(err) : resolve(d)))
  })
  try {
    const rows = await new Promise<Record<string, string | null>[]>((resolve, reject) =>
      db.all(
        `SELECT b.BookmarkID AS id, b.Text AS text, b.Annotation AS note, b.DateCreated AS created,
                b.StartContainerPath AS locator, b.Type AS type, c.Title AS title, c.Attribution AS author,
                ch.Title AS chapter
           FROM Bookmark b
           LEFT JOIN content c ON c.ContentID = b.VolumeID AND c.ContentType = 6
           LEFT JOIN content ch ON ch.ContentID = b.ContentID`,
        (err, r) => (err ? reject(err) : resolve(r as Record<string, string | null>[]))
      )
    )
    return rows
      .filter((r) => r.title)
      .map((r) => ({
        source: 'kobo',
        externalKey: String(r.id),
        kind: (r.type === 'dogear' ? 'bookmark' : r.text ? 'highlight' : 'note') as AnnotationKind,
        bookTitle: r.title!,
        bookAuthor: r.author ?? undefined,
        text: r.text ?? undefined,
        note: r.note ?? undefined,
        chapter: r.chapter ?? undefined,
        locator: r.locator ?? undefined,
        createdAt: r.created ? validDate(new Date(r.created)) : undefined
      }))
  } finally {
    await new Promise<void>((resolve) => db.close(() => resolve()))
  }
}

export interface AnnotationImportReport {
  read: number
  created: number
  updated: number
  linked: number
  unlinkedBooks: string[]
}

/** Saves imported annotations for a user, linking each book to a work in the library when one matches. */
export async function importAnnotations(userId: string, records: ImportedAnnotation[]): Promise<AnnotationImportReport> {
  const report: AnnotationImportReport = { read: records.length, created: 0, updated: 0, linked: 0, unlinkedBooks: [] }
  const works = new Map<string, string | null>()
  for (const r of records) {
    const bookKey = `${r.bookTitle}\u0000${r.bookAuthor ?? ''}`
    if (!works.has(bookKey)) {
      const workId = await findWorkByTitle(r.bookTitle, r.bookAuthor)
      works.set(bookKey, workId)
      if (!workId) report.unlinkedBooks.push(r.bookTitle)
    }
    const workId = works.get(bookKey) ?? null
    const { created } = await upsertAnnotation({ ...r, userId, workId })
    if (created) report.created++
    else report.updated++
    if (workId) report.linked++
  }
  return report
}
