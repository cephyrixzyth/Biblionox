import type { MetadataCandidate } from '@biblionox/sdk'
import type { Sequelize } from 'sequelize'
import { canSeeWork, type Access } from '../auth/access.js'
import { matchBook } from '../library/match.js'
import { ReadingListLine, WantedItem, type AcquireFormat } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { detectFormat, parseCsv, readHistoryCsv } from '../trackers/history.js'
import { authorKey, isbns, matchingWorks, sameTitle } from './arrivals.js'
import { normalise } from './release.js'
import { findOrCreateWork, hasLocalCopy, loadWork, want, type BookFacts } from './wanted.js'

export const MAX_LINES = 2000
export const MAX_BYTES = 2 * 1024 * 1024
/** Lines looked up with the metadata providers in one go; the next preview does more. */
export const LOOKUPS = 60

export interface ListLine {
  line: string
  title?: string
  author?: string
  isbn?: string
}

/**
 * The books a pasted list or file names: ISBNs, "Title - Author" lines, or the to-read books of
 * a Goodreads or StoryGraph export.
 */
export function parseList(text: string): { lines: ListLine[]; skipped: number } {
  if (Buffer.byteLength(text) > MAX_BYTES) throw new Error('The list is larger than 2 MB')
  const header = parseCsv(text.slice(0, 4000).split(/\r?\n/)[0] ?? '')[0]?.map((c) => c.trim())
  let lines: ListLine[]
  let skipped = 0
  if (header && detectFormat(header)) {
    const rows = readHistoryCsv(text).rows
    const toRead = rows.filter((r) => r.history.status === 'want')
    skipped = rows.length - toRead.length
    lines = toRead.map((r) => ({ line: [r.title, r.authors[0]].filter(Boolean).join(' - '), title: r.title, author: r.authors[0], isbn: r.isbns[0] }))
  } else {
    lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
      .map((line) => {
        const digits = line.replace(/^isbn(?:-1[03])?:?/i, '').replace(/[\s-]/g, '')
        if (/^(\d{13}|\d{9}[\dXx])$/.test(digits)) return { line, isbn: digits.toUpperCase() }
        // The last dash splits, so a dash inside a title stays with the title.
        const parts = line.split(/\t+| [-–—] /)
        const author = parts.length > 1 ? parts.pop()!.trim() : undefined
        return { line, title: parts.join(' - ').trim(), author }
      })
  }
  if (lines.length > MAX_LINES) throw new Error(`A list can have at most ${MAX_LINES} books`)
  return { lines, skipped }
}

const keyOf = (l: ListLine, format: AcquireFormat) => `${format}|${l.isbn ?? `${normalise(l.title ?? l.line)}|${authorKey(l.author ?? '')}`}`.slice(0, 191)

export type LineStatus = 'found' | 'here' | 'wanted' | 'added' | 'notfound' | 'unchecked'

export interface PreviewRow {
  key: string
  line: string
  status: LineStatus
  title?: string
  authors?: string[]
}

/** What the providers said, kept a while so more of a long list can be checked and then added. */
const looked = new Map<string, { at: number; facts: BookFacts | null }>()
/** Each person's last preview: only what it showed can be added. */
const previews = new Map<string, { at: number; format: AcquireFormat; found: Map<string, BookFacts> }>()
const TTL = 30 * 60_000

function forget(map: Map<string, { at: number }>, now = Date.now()) {
  for (const [k, v] of map) if (now - v.at > TTL) map.delete(k)
}

const factsOf = (c: MetadataCandidate, isbn?: string): BookFacts => ({
  title: c.title,
  authors: c.authors,
  isbn: c.isbn ?? isbn,
  series: c.series?.[0],
  publishedDate: c.publishedDate,
  description: c.description?.slice(0, 2000),
  language: c.language,
  externalIds: c.externalIds
})

/** The first answer that is the book on the line, or null. */
async function lookUp(host: PluginHost, l: ListLine, format: AcquireFormat, order: string[]) {
  const kind = format === 'audiobook' ? 'audiobook' : format === 'comic' ? 'comic' : 'book'
  const { candidates, errors } = await matchBook(host, l.isbn ? { isbn: l.isbn, kind } : { title: l.title, author: l.author, kind }, order)
  const author = authorKey(l.author ?? '')
  const hit = candidates.find((c) => {
    if (!c.title) return false
    if (l.isbn && c.isbn && isbns(l.isbn).includes(c.isbn.replace(/-/g, ''))) return true
    if (!l.title) return !!l.isbn
    return sameTitle(l.title, c.title) && (!author || (c.authors ?? []).some((a) => authorKey(a) === author))
  })
  // A provider that failed may be the one that knows it, so that isn't remembered as "not found".
  return { facts: hit ? factsOf(hit, l.isbn) : null, sure: !!hit || !errors.length }
}

export async function previewList(host: PluginHost | undefined, access: Access, text: string, format: AcquireFormat, order: string[]) {
  const { lines, skipped } = parseList(text)
  forget(looked)
  forget(previews)
  const done = new Set((await ReadingListLine.findAll({ where: { userId: access.userId }, attributes: ['key'] })).map((r) => r.get('key') as string))
  const found = new Map<string, BookFacts>()
  const rows: PreviewRow[] = []
  const seen = new Set<string>()
  let lookups = 0
  for (const l of lines) {
    const key = keyOf(l, format)
    if (seen.has(key)) continue
    seen.add(key)
    const row: PreviewRow = { key, line: l.line, status: 'notfound', title: l.title, authors: l.author ? [l.author] : [] }
    rows.push(row)
    if (done.has(key)) {
      row.status = 'added'
      continue
    }
    let local = false
    for (const workId of await matchingWorks({ isbn: l.isbn, title: l.title, author: l.author }, { titleAlone: true })) {
      const work = await loadWork(workId)
      // A book this person may not see is treated as not here at all.
      if (!work || (hasLocalCopy(work, format) && !(await canSeeWork(access, workId)))) continue
      row.title = work.get('title') as string
      if (hasLocalCopy(work, format)) row.status = 'here'
      else if (await WantedItem.count({ where: { workId, format, status: ['wanted', 'upcoming', 'grabbed'] } })) row.status = 'wanted'
      else {
        row.status = 'found'
        found.set(key, { title: row.title, authors: row.authors, isbn: l.isbn })
      }
      local = true
      break
    }
    if (local) continue
    const lookupKey = key.slice(key.indexOf('|') + 1) + `|${format}`
    let hit = looked.get(lookupKey)
    if (!hit) {
      if (!host || lookups >= LOOKUPS) {
        row.status = host ? 'unchecked' : 'notfound'
        continue
      }
      lookups++
      const { facts, sure } = await lookUp(host, l, format, order)
      hit = { at: Date.now(), facts }
      if (sure) looked.set(lookupKey, hit)
    }
    if (hit.facts) {
      Object.assign(row, { status: 'found', title: hit.facts.title, authors: hit.facts.authors ?? [] })
      found.set(key, hit.facts)
    }
  }
  previews.set(access.userId, { at: Date.now(), format, found })
  return { rows, skipped }
}

/** Wants the chosen lines of the last preview. Each line is acted on once. */
export async function addFromList(sequelize: Sequelize, userId: string, keys: string[], libraryId: string | null) {
  const preview = previews.get(userId)
  if (!preview || Date.now() - preview.at > TTL) throw new Error('Preview the list again before adding')
  let added = 0
  const ready: string[] = []
  for (const key of new Set(keys)) {
    const facts = preview.found.get(key)
    if (!facts) continue
    const [line, fresh] = await ReadingListLine.findOrCreate({ where: { userId, key } })
    if (!fresh) continue
    try {
      const { work } = await findOrCreateWork(sequelize, facts)
      const date = /^\d{4}-\d{2}-\d{2}/.exec(facts.publishedDate ?? '')?.[0] ?? null
      const row = await want({ workId: work.get('id') as string, format: preview.format, libraryId, releaseDate: date })
      added++
      if (row.get('status') === 'wanted') ready.push(row.get('id') as string)
    } catch (err) {
      await line.destroy()
      throw err
    }
  }
  return { added, ready }
}
