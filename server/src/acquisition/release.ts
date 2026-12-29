import type { Release } from '@biblionox/sdk'
import { readRange } from '../comics/numbers.js'
import type { AcquireFormat } from '../model/index.js'
import { fitsIssue, type WantedIssue } from './issues.js'

/** File types a release name can announce, and the media kind each belongs to. */
export const FILE_TYPES: Record<string, AcquireFormat> = {
  epub: 'ebook',
  kepub: 'ebook',
  azw3: 'ebook',
  azw: 'ebook',
  mobi: 'ebook',
  pdf: 'ebook',
  fb2: 'ebook',
  djvu: 'ebook',
  m4b: 'audiobook',
  m4a: 'audiobook',
  mp3: 'audiobook',
  flac: 'audiobook',
  ogg: 'audiobook',
  opus: 'audiobook',
  aac: 'audiobook',
  cbz: 'comic',
  cbr: 'comic',
  cb7: 'comic'
}

const LANGUAGES: [RegExp, string][] = [
  [/\b(english|eng)\b/i, 'en'],
  [/\b(german|deutsch|ger|deu)\b/i, 'de'],
  [/\b(french|fran[cç]ais|fre|fra)\b/i, 'fr'],
  [/\b(spanish|espa[nñ]ol|spa|esp)\b/i, 'es'],
  [/\b(italian|italiano|ita)\b/i, 'it'],
  [/\b(dutch|nederlands|nld)\b/i, 'nl'],
  [/\b(portuguese|portugu[eê]s|por)\b/i, 'pt'],
  [/\b(russian|rus)\b/i, 'ru'],
  [/\b(japanese|jpn)\b/i, 'ja'],
  [/\b(polish|polski|pol)\b/i, 'pl'],
  [/\b(swedish|svenska|swe)\b/i, 'sv']
]

export interface ParsedRelease {
  /** The name with tags, file types and group names taken out. */
  cleanTitle: string
  fileTypes: string[]
  kind: AcquireFormat | null
  year?: number
  language?: string
  bitrateKbps?: number
  abridged?: boolean
  retail: boolean
  volume?: number
  /** Issues or volumes a pack covers ("v01-14", "#001-144"). */
  range?: { from: number; to: number; volumes: boolean }
}

/** Reads what a release name says about itself. */
export function parseRelease(name: string): ParsedRelease {
  const lower = name.toLowerCase()
  const fileTypes = Object.keys(FILE_TYPES).filter((t) => new RegExp(`(^|[^a-z0-9])${t}([^a-z0-9]|$)`, 'i').test(lower))
  const kinds = [...new Set(fileTypes.map((t) => FILE_TYPES[t]))]
  let kind: AcquireFormat | null = kinds.length === 1 ? kinds[0] : null
  if (!kind && /\b(audiobook|audio ?book|unabridged|narrated)\b/i.test(name)) kind = 'audiobook'
  if (!kind && /\b(comic|graphic novel|manga)\b/i.test(name)) kind = 'comic'
  if (!kind && /\b(ebook|e-book)\b/i.test(name)) kind = 'ebook'
  const yearMatch = /(?:^|[\s.([_-])((?:19|20)\d{2})(?=$|[\s.)\]_-])/.exec(name)
  const bitrate = /\b(\d{2,3})\s?k(?:bps|b\/s|bit)?\b/i.exec(name)
  const volume = /\b(?:v|vol\.?\s?|volume\s|#)(\d{1,4})\b/i.exec(name)
  const language = LANGUAGES.find(([re]) => re.test(name))?.[1]
  const abridged = /\bunabridged\b/i.test(name) ? false : /\babridged\b/i.test(name) ? true : undefined

  const cleanTitle = name
    .replace(/\.(torrent|nzb)$/i, '')
    .replace(/\[[^\]]*\]|\{[^}]*\}/g, ' ')
    .replace(/\(([^)]*)\)/g, (_m, inner: string) => (/^[\p{L}\s.'-]+$/u.test(inner) && !LANGUAGES.some(([re]) => re.test(inner)) ? ` ${inner} ` : ' '))
    .replace(new RegExp(`(^|[^a-z0-9])(${Object.keys(FILE_TYPES).join('|')})(?=[^a-z0-9]|$)`, 'gi'), ' ')
    .replace(/\b(retail|unabridged|abridged|audiobook|ebook|e-book|\d{2,3}\s?kbps|\d{2,3}k|scan|webrip|multi)\b/gi, ' ')
    .replace(/(?:^|[\s.(_-])(?:19|20)\d{2}(?=$|[\s.)_-])/g, ' ')
    .replace(/[._]+/g, ' ')
    .replace(/\s+-\s*$/g, '')
    .replace(/\s+/g, ' ')
    .trim()

  return {
    cleanTitle,
    fileTypes,
    kind,
    year: yearMatch ? Number(yearMatch[1]) : undefined,
    language,
    bitrateKbps: bitrate ? Number(bitrate[1]) : undefined,
    abridged,
    retail: /\bretail\b/i.test(name),
    volume: volume ? Number(volume[1]) : undefined,
    range: readRange(name) ?? undefined
  }
}

/** Lower case, accents and punctuation removed, "&" read as "and". */
export function normalise(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

const STOP = new Set(['the', 'a', 'an', 'of', 'and', 'to', 'in', 'on', 'by'])
const words = (s: string) => normalise(s).split(' ').filter((w) => w && !STOP.has(w))

export interface WantedBook {
  title: string
  authors: string[]
  series?: string
  position?: string
  year?: number
  /** Other titles in the series or by the author, so a release naming one of them is passed over. */
  siblings?: string[]
  /** Set for a magazine: the issue is told by its date, not by title and author. */
  issue?: WantedIssue
}

/**
 * How well a release name fits the book, 0 to 1. Every word of the title must be there for a
 * high score; the author's surname adds to it, and a name with lots of other words loses a
 * little (it may be a box set or a different book with a similar title).
 */
export function matchScore(releaseName: string, book: WantedBook): number {
  const haystack = new Set(words(releaseName))
  const title = words(book.title.replace(/[:(].*$/, '')) // Subtitles are often left out.
  if (!title.length) return 0
  const found = title.filter((w) => haystack.has(w)).length / title.length
  if (found < 1 && title.length <= 2) return found * 0.5
  const surnames = book.authors.map((a) => words(a).pop()).filter(Boolean) as string[]
  const author = surnames.length ? (surnames.some((s) => haystack.has(s)) ? 1 : 0) : 0.5
  const extra = Math.max(0, haystack.size - title.length - 4)
  let score = found * 0.7 + author * 0.3 - Math.min(0.15, extra * 0.01)
  if (book.year) {
    const year = parseRelease(releaseName).year
    if (year && Math.abs(year - book.year) > 1 && found === 1) score -= 0.05
  }
  return Math.max(0, Math.min(1, score))
}

/** How well a release name fits what is wanted: a book by its words, a magazine by the issue it names. */
export function bookFit(releaseName: string, book: WantedBook): number {
  return book.issue ? Number(fitsIssue(releaseName, book.issue)) : matchScore(releaseName, book)
}

/** "Title: Subtitle" and "Title (Series #2)" without what follows. */
const mainTitle = (t: string) => t.replace(/[:(].*$/, '')
/** Dots and underscores as spaces, keeping decimals such as "2.5". */
const spaced = (name: string) => name.replace(/_+|\.(?!\d)|(?<!\d)\./g, ' ').replace(/\s+/g, ' ')

/** Several books in one, whatever kind of release. */
export const BUNDLE =
  /\b(box(?:ed)?[ -]?set|omnibus|(?:complete|entire) (?:\w+ )?(?:series|collection|saga|works)|(?:books|book|vols?|volumes) ?#?\d+ ?(?:-|–|to|&) ?#?\d+|\d+[ -]books? (?:collection|set|bundle)|book bundle|collection|(?:complete )?(?:trilogy|duology|quartet) (?:set|collection)|complete (?:trilogy|duology|quartet))\b/i
/** Something about a book, or a piece of one. */
export const COMPANION =
  /\b(summary (?:of|and|&)|study guide|sparknotes|cliffs ?notes|workbook (?:for|to)|analysis of|sampler|sample|excerpt|free preview|preview edition|conversation starters)\b/i

/** A pattern found in the release that the book's own title doesn't explain. */
function beyondTitle(re: RegExp, name: string, title: string) {
  const found = re.exec(name)?.[0]
  return !!found && !re.test(title)
}

/** The part of a title that tells books of a series apart. */
function ownTitle(title: string, series?: string) {
  const main = mainTitle(title)
  const inSeries = new Set(words(series ?? ''))
  const sub = /:\s*(.+)$/.exec(title)?.[1]
  return sub && words(main).every((w) => inSeries.has(w)) ? mainTitle(sub) : main
}

/** The series numbers a release names: "Book 3", "#3", "Vol. 3" or the series name and a number. */
function numbersNamed(name: string, book: WantedBook) {
  let text = spaced(name)
  // A number that is part of the title is not a place in the series.
  const inTitle = new Set(normalise(book.title).split(' '))
  const found: number[] = []
  const series = words(book.series ?? '').length ? book.series!.replace(/^(the|a|an)\s+/i, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : null
  const patterns = [/(?:\b(?:book|bk|vol|volume)\b ?|#) ?(\d{1,3}(?:\.\d)?)(?![\d-])/gi]
  if (series) patterns.push(new RegExp(`\\b${series}[ ,\\[\\(-]{0,4}(?:(?:book|bk|vol|volume) ?|#)?(\\d{1,2}(?:\\.\\d)?)(?![\\d-])`, 'gi'))
  text = text.replace(/\b(19|20)\d{2}\b/g, ' ')
  for (const re of patterns) for (const m of text.matchAll(re)) if (!inTitle.has(m[1])) found.push(Number(m[1]))
  return found
}

interface Person {
  first: string
  last: string
  shown: string
}

/** The people a release name seems to credit: "First Last - Title", "Title by First Last", "Last, First". */
function creditsIn(name: string, title: string[]): Person[] {
  const parts = spaced(name.replace(/\[[^\]]*\]|\([^)]*\)|\{[^}]*\}/g, ' '))
    .split(/ [-–—] | by /i)
    .flatMap((p) => p.split(/ (?:&|and) |;/i))
  const people: Person[] = []
  for (let part of parts) {
    const swapped = /^ *([\p{L}'-]+), +([\p{L}'. -]+?) *$/u.exec(part)
    if (swapped) part = `${swapped[2]} ${swapped[1]}`
    const shown = part.replace(new RegExp(`\\b(${Object.keys(FILE_TYPES).join('|')}|retail|unabridged|abridged|audiobook|ebook|(?:19|20)\\d{2})\\b`, 'gi'), ' ').replace(/\s+/g, ' ').trim()
    const tokens = normalise(shown).split(' ')
    if (tokens.length < 2 || tokens.length > 4 || !/^[\p{L}'. -]+$/u.test(shown) || title.every((w) => tokens.includes(w))) continue
    people.push({ first: tokens[0], last: tokens[tokens.length - 1], shown })
  }
  return people
}

/** "M", "Mira" and "JRR" against "J": one is the start of the other. */
const sameFirst = (a: string, b: string) => a.startsWith(b) || b.startsWith(a)

/** One letter added, dropped or changed: close enough to be mistaken for each other. */
function nearly(a: string, b: string) {
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1 || a === b) return false
  let i = 0
  while (a[i] === b[i]) i++
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i)
}

/** The other person a release credits, when it is someone with a similar name and not the author. */
function namesake(name: string, book: WantedBook): string | null {
  const authors = book.authors.map((a) => normalise(a).split(' ')).filter((t) => t.length > 1)
  if (!authors.length) return null
  const have = new Set(normalise(name).split(' '))
  const people = creditsIn(name, words(mainTitle(book.title)))
  const isAuthor = (p: Person) => authors.some((a) => p.last === a[a.length - 1] && sameFirst(p.first, a[0]))
  if (people.some(isAuthor)) return null
  const similar = people.find((p) =>
    authors.some((a) => {
      const last = a[a.length - 1]
      if (p.last === last || nearly(p.last, last)) return !sameFirst(p.first, a[0]) || p.last !== last
      return p.first === a[0] && a[0].length > 2 && !have.has(last)
    })
  )
  return similar?.shown ?? null
}

/**
 * Why a release that fits by its words is still not this book: several books in one, something
 * about the book, another book of the series, or another author.
 */
export function identityProblems(name: string, book: WantedBook, kind: AcquireFormat, parsed: ParsedRelease): string[] {
  const problems: string[] = []
  const text = spaced(name)
  const comicPack = kind === 'comic' && !!parsed.range
  if (!comicPack && beyondTitle(BUNDLE, text, book.title)) problems.push('A box set or omnibus, not one book')
  if (beyondTitle(COMPANION, text, book.title)) problems.push('A summary, study guide or sample')

  const want = Number(book.position)
  const numbers = kind === 'comic' || !book.position || !Number.isFinite(want) ? [] : numbersNamed(name, book)
  const rightNumber = numbers.includes(want)
  if (numbers.length && !rightNumber) problems.push(`Number ${numbers[0]} in the series, not ${book.position}`)

  const have = new Set(words(name))
  const own = words(ownTitle(book.title, book.series))
  const inSeries = new Set(words(book.series ?? ''))
  const hasAll = own.every((w) => have.has(w))
  const sibling = (book.siblings ?? []).find((s) => {
    const other = words(ownTitle(s, book.series))
    if (!other.length || !other.every((w) => have.has(w)) || other.every((w) => own.includes(w))) return false
    // Both titles are there: the longer one wins, and so does a title over the bare series name.
    return !hasAll || own.every((w) => other.includes(w)) || own.every((w) => inSeries.has(w))
  })
  if (sibling) problems.push(`Looks like another book: ${sibling}`)
  else if (book.series && kind !== 'comic' && !rightNumber && ownTitle(book.title, book.series) !== mainTitle(book.title) && !hasAll)
    problems.push('Only the series name matches, not the title')

  const other = namesake(name, book)
  if (other) problems.push(`By another author: ${other}`)
  return problems
}

export interface ProfileRules {
  /** File types in order of preference; anything else is rejected. */
  formats: string[]
  minSizeMb?: number
  maxSizeMb?: number
  minSeeders?: number
  /** Each of these must appear in the name. */
  required?: string[]
  /** None of these may appear in the name. */
  forbidden?: string[]
  /** Extra points when a word appears. Negative scores push a release down without rejecting it. */
  preferred?: { term: string; score: number }[]
  /** Language codes to accept; a release that names another language is rejected. */
  languages?: string[]
  /** Reject abridged audiobooks. */
  unabridgedOnly?: boolean
  /** Releases scoring below this are not grabbed automatically. */
  minScore?: number
  /** Comics: accept packs that cover the wanted issue among others. On unless set to false. */
  allowPacks?: boolean
  /** Named patterns matched against release names, each adding (or taking away) points, or rejecting. */
  customFormats?: CustomFormat[]
  /**
   * Minutes to wait after a release is posted before grabbing it automatically, by protocol, so
   * a better one has time to turn up. A release scoring at least bypassScore is grabbed at once.
   */
  delay?: { torrent?: number; usenet?: number; soulseek?: number; direct?: number; bypassScore?: number }
}

export interface CustomFormat {
  name: string
  /** A regular expression, matched without regard to case. */
  pattern: string
  score: number
  /** Reject releases that match, rather than scoring them. */
  reject?: boolean
}

const patterns = new Map<string, RegExp | null>()
/** A custom format's pattern, compiled once. Null when it isn't a valid expression. */
export function customPattern(pattern: string): RegExp | null {
  if (!patterns.has(pattern)) {
    let re: RegExp | null
    try {
      re = pattern.length <= 300 ? new RegExp(pattern, 'i') : null
    } catch {
      re = null
    }
    if (patterns.size > 500) patterns.clear()
    patterns.set(pattern, re)
  }
  return patterns.get(pattern)!
}

/**
 * Minutes left before an automatic grab may take this release, by the profile's delay for its
 * protocol counted from when it was posted. 0 when it may go now.
 */
export function waitMinutes(d: Pick<Decision, 'release' | 'score'>, rules: ProfileRules, now = Date.now()): number {
  const delay = rules.delay?.[d.release.protocol as keyof NonNullable<ProfileRules['delay']>] ?? 0
  if (!delay || !d.release.publishedAt) return 0
  if (rules.delay?.bypassScore !== undefined && d.score >= rules.delay.bypassScore) return 0
  const posted = Date.parse(d.release.publishedAt)
  if (!Number.isFinite(posted)) return 0
  return Math.max(0, Math.ceil(delay - (now - posted) / 60_000))
}

export const DEFAULT_RULES: Record<AcquireFormat, ProfileRules> = {
  ebook: { formats: ['epub', 'kepub', 'azw3', 'mobi', 'pdf'], maxSizeMb: 200, minSeeders: 1, languages: ['en'], minScore: 40 },
  audiobook: { formats: ['m4b', 'mp3', 'm4a', 'flac', 'opus', 'ogg'], minSizeMb: 5, maxSizeMb: 8000, minSeeders: 1, languages: ['en'], unabridgedOnly: true, minScore: 40 },
  comic: { formats: ['cbz', 'cbr', 'cb7', 'pdf'], maxSizeMb: 2000, minSeeders: 1, minScore: 40 }
}

export interface Decision {
  release: Release
  parsed: ParsedRelease
  match: number
  score: number
  /** Why it can't be used; empty when it can. */
  rejections: string[]
  /** Points by reason, so people can see how a score came about. */
  breakdown: Record<string, number>
}

const includesWord = (name: string, term: string) => normalise(name).includes(normalise(term))

/**
 * Scores one release against the book and the quality profile. The best format earns 100 points
 * and each step down the profile's list costs 15; how well the name fits the book adds up to 50;
 * seeders, retail and preferred words add the rest.
 */
export function decide(release: Release, book: WantedBook, kind: AcquireFormat, rules: ProfileRules, blocked: Set<string>): Decision {
  const parsed = parseRelease(release.title)
  const rejections: string[] = []
  const breakdown: Record<string, number> = {}
  const match = bookFit(release.title, book)

  if (blocked.has(release.guid)) rejections.push('On the blocklist')
  if (parsed.kind && parsed.kind !== kind) rejections.push(`Looks like ${parsed.kind === 'audiobook' ? 'an audiobook' : `a ${parsed.kind}`}`)
  const types = parsed.fileTypes.length ? parsed.fileTypes : (release.files ?? []).map((f) => f.name.split('.').pop()?.toLowerCase() ?? '').filter((t) => t in FILE_TYPES)
  const ranks = types.map((t) => rules.formats.indexOf(t)).filter((i) => i >= 0)
  if (types.length && !ranks.length) rejections.push(`Format not wanted: ${[...new Set(types)].join(', ')}`)
  const rank = ranks.length ? Math.min(...ranks) : null
  breakdown.format = rank === null ? 50 : 100 - rank * 15 // Unknown format: middle of the road.

  // A comic pack: the series name must match and the range must cover the wanted issue.
  let effective = match
  if (kind === 'comic' && parsed.range) {
    const want = Number(book.position)
    if (rules.allowPacks === false) rejections.push('Packs are turned off')
    else if (book.position && Number.isFinite(want) && (want < parsed.range.from || want > parsed.range.to))
      rejections.push(`Pack covers ${parsed.range.from} to ${parsed.range.to}, not ${book.position}`)
    else if (book.series) {
      effective = Math.max(match, matchScore(release.title, { title: book.series, authors: book.authors }))
      breakdown.pack = -5 // A single issue is a closer fit when there is one.
    }
  }
  if (effective < 0.6) rejections.push(book.issue ? 'Not this issue of the magazine' : 'Name does not match the book')
  else if (!book.issue) rejections.push(...identityProblems(release.title, book, kind, parsed))
  breakdown.match = Math.round(effective * 50)

  const mb = release.size ? release.size / 1_048_576 : undefined
  if (mb !== undefined && rules.minSizeMb && mb < rules.minSizeMb) rejections.push(`Smaller than ${rules.minSizeMb} MB`)
  if (mb !== undefined && rules.maxSizeMb && mb > rules.maxSizeMb) rejections.push(`Larger than ${rules.maxSizeMb} MB`)
  if (release.protocol === 'torrent') {
    const seeders = release.seeders ?? 0
    if (rules.minSeeders && seeders < rules.minSeeders) rejections.push(`Fewer than ${rules.minSeeders} seeders`)
    breakdown.seeders = Math.min(20, Math.round(5 * Math.log2(1 + seeders)))
  }
  for (const w of rules.required ?? []) if (!includesWord(release.title, w)) rejections.push(`Missing "${w}"`)
  for (const w of rules.forbidden ?? []) if (includesWord(release.title, w)) rejections.push(`Contains "${w}"`)
  for (const p of rules.preferred ?? []) if (includesWord(release.title, p.term)) breakdown[`"${p.term}"`] = p.score
  if (parsed.language && rules.languages?.length && !rules.languages.includes(parsed.language)) rejections.push(`Language: ${parsed.language}`)
  if (kind === 'audiobook') {
    if (parsed.abridged === true && rules.unabridgedOnly) rejections.push('Abridged')
    if (parsed.abridged === false) breakdown.unabridged = 5
    if (parsed.bitrateKbps && parsed.bitrateKbps < 32) rejections.push('Bitrate below 32 kbps')
    else if (parsed.bitrateKbps && parsed.bitrateKbps >= 64) breakdown.bitrate = 5
  }
  if (parsed.retail) breakdown.retail = 10
  for (const f of rules.customFormats ?? []) {
    if (!customPattern(f.pattern)?.test(release.title)) continue
    if (f.reject) rejections.push(`Matches "${f.name}"`)
    else breakdown[f.name] = f.score
  }

  const score = Object.values(breakdown).reduce((a, b) => a + b, 0)
  return { release, parsed, match: effective, score, rejections, breakdown }
}

/** Usable releases first, best score first; ties go to more seeders, then the smaller file. */
export function rank(decisions: Decision[]): Decision[] {
  return [...decisions].sort(
    (a, b) =>
      Number(a.rejections.length > 0) - Number(b.rejections.length > 0) ||
      b.score - a.score ||
      (b.release.seeders ?? 0) - (a.release.seeders ?? 0) ||
      (a.release.size ?? 0) - (b.release.size ?? 0)
  )
}
