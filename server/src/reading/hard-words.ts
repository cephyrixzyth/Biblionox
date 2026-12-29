import { Op } from 'sequelize'
import { BookText, BookTextFile, Work } from '../model/index.js'
import { candidates, type DictionaryEntry } from './dictionary.js'

/**
 * Which words are hard is judged by how seldom they turn up in this library's own books of the same
 * language, so no word list has to come with the server. A sample is counted and kept for a day.
 */
const BOOKS = 80
const PASSAGES_PER_BOOK = 40
/** One book's pet word counts at most this often, so it doesn't pass for a common one. */
const PER_BOOK = 3
/** Below this many words, or books, there is too little to go by. */
const LEAST_WORDS = 20_000
const LEAST_BOOKS = 3
const KEEP_MS = 86_400_000

/** How often in a million words the hard ones turn up at most: only the rarest, some, or many. */
const SELDOM = { 1: 3, 2: 12, 3: 40 } as const
export type HardLevel = keyof typeof SELDOM

export const WORDS_AT_ONCE = 5000
const HINT = 90

export interface Counts {
  books: number
  total: number
  of: Map<string, number>
}

const base = (language: string) => language.toLowerCase().split(/[-_]/)[0]
const wordsIn = (text: string) => text.toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? []

/** Counts a sample of each book's words. */
export function countWords(books: string[][]): Counts {
  const of = new Map<string, number>()
  let total = 0
  for (const passages of books) {
    const here = new Map<string, number>()
    for (const text of passages)
      for (const w of wordsIn(text)) {
        total++
        here.set(w, (here.get(w) ?? 0) + 1)
      }
    for (const [w, n] of here) of.set(w, (of.get(w) ?? 0) + Math.min(n, PER_BOOK))
  }
  return { books: books.length, total, of }
}

/** Each language's counts, or the counting still under way. */
const kept = new Map<string, { at: number; counts: Promise<Counts> }>()
export const forgetCounts = () => kept.clear()

async function sample(language: string): Promise<Counts> {
  const spelled = { [Op.or]: [language, language.toUpperCase()].flatMap((l) => [{ language: l }, { language: { [Op.like]: `${l}-%` } }]) }
  const works = (await Work.findAll({ where: spelled, attributes: ['id'], order: [['createdAt', 'DESC'], ['id', 'ASC']], limit: 2000, raw: true })) as unknown as { id: string }[]
  const books: string[][] = []
  const seen = new Set<string>()
  for (let i = 0; i < works.length && books.length < BOOKS; i += 200) {
    const files = await BookTextFile.findAll({ where: { workId: { [Op.in]: works.slice(i, i + 200).map((w) => w.id) }, status: 'done' }, attributes: ['id', 'workId', 'passages'], order: [['id', 'ASC']] })
    for (const f of files) {
      if (books.length >= BOOKS) break
      if (seen.has(f.get('workId') as string)) continue
      seen.add(f.get('workId') as string)
      // Spread over the whole book.
      const all = f.get('passages') as number
      const step = Math.max(1, all / PASSAGES_PER_BOOK)
      const seqs = Array.from({ length: Math.min(all, PASSAGES_PER_BOOK) }, (_, k) => Math.floor(k * step))
      const rows = await BookText.findAll({ where: { textFileId: f.get('id') as string, seq: { [Op.in]: seqs } }, attributes: ['text'] })
      books.push(rows.map((r) => r.get('text') as string))
    }
  }
  return countWords(books)
}

export function countsFor(language: string): Promise<Counts> {
  const key = base(language)
  const old = kept.get(key)
  if (old && Date.now() - old.at < KEEP_MS) return old.counts
  const counts = sample(key)
  kept.set(key, { at: Date.now(), counts })
  // A failed or too small count is not worth keeping for a day.
  const drop = () => void (kept.get(key)?.counts === counts && kept.delete(key))
  counts.then((c) => !enough(c) && drop(), drop)
  return counts
}

export const enough = (c: Counts) => c.total >= LEAST_WORDS && c.books >= LEAST_BOOKS

/** A dictionary entry in a few words: the start of its first meaning. */
export function shortHint(entry: DictionaryEntry): string {
  let text = entry.definition
  if (entry.kind === 'html')
    text = text
      .replace(/<\/?(br|p|li|div|ol|ul|h\d)\b[^>]*>/gi, '\n')
      .replace(/<[^>]*>/g, '')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&nbsp;/g, ' ')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, '&')
  const lines = text
    .split('\n')
    .map((l) => l.replace(/^\s*(\[[^\]]*\]|\/[^/]*\/|\d+[.)]|[-•*])\s*/, '').replace(/\s+/g, ' ').trim())
    // The word itself and "noun" say nothing about what it means.
    .filter((l) => l.length > 2 && l.toLowerCase() !== entry.word.toLowerCase())
  const first = lines.find((l) => l.includes(' ')) ?? lines[0] ?? ''
  if (first.length <= HINT) return first
  const cut = first.slice(0, HINT)
  const end = Math.max(cut.lastIndexOf(';'), cut.lastIndexOf('. '))
  return end > 25 ? cut.slice(0, end) : `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 40))}…`
}

/** The hard ones among these words, each with a short hint; words no dictionary has are left out. */
export function hardWords(words: string[], counts: Counts, level: HardLevel, language: string, lookup: (word: string) => DictionaryEntry[]): Record<string, string> {
  const most = (SELDOM[level] * counts.total) / 1_000_000
  const out: Record<string, string> = {}
  for (const word of new Set(words)) {
    // "Walked" is no harder than "walk".
    if (candidates(word, language).some((form) => (counts.of.get(form.toLowerCase()) ?? 0) > most)) continue
    const entry = lookup(word)[0]
    const hint = entry && shortHint(entry)
    if (hint) out[word] = hint
  }
  return out
}
