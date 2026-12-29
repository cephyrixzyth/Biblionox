import { BookText, BookTextFile, Edition, File, Holding, Work } from '../model/index.js'
import { holdingAllowed, type Access } from '../auth/access.js'
import { MAX_PASSAGES } from './indexer.js'

export interface Measure {
  words: number
  sentences: number
  syllables: number
}

const base = (language: string | null) => (language ?? '').toLowerCase().split(/[-_]/)[0]
/** Languages written without spaces between words. */
const UNSPACED = new Set(['ja', 'zh', 'th', 'lo', 'km', 'my'])
const WORD = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu

function syllables(word: string, language: string): number {
  const w = word.toLowerCase()
  if (language === 'es') return Math.max(1, (w.match(/[aeo\u00e1\u00e9\u00f3\u00ed\u00fa]|[iu\u00fc]+(?![aeo\u00e1\u00e9\u00f3])/g) ?? []).length)
  // A closing silent e isn't said, except in "-le" (table).
  return Math.max(1, (w.replace(/(?:[^laeiouy]es|[^laeiouy]ed|[^laeiouy]e)$/, '').match(/[aeiouy]+/g) ?? []).length)
}

export function measure(text: string, language: string | null): Measure {
  const lang = base(language)
  const words = UNSPACED.has(lang)
    ? [...new Intl.Segmenter(lang, { granularity: 'word' }).segment(text)].filter((s) => s.isWordLike).map((s) => s.segment)
    : (text.match(WORD) ?? [])
  const scored = lang in FORMULAS
  return {
    words: words.length,
    sentences: (text.match(/[.!?…]+(?=[\s"'”’)]|$)|[。！？]+/g) ?? []).length,
    syllables: scored ? words.reduce((n, w) => n + syllables(w, lang), 0) : 0
  }
}

/** Reading ease from 0 (hard) to 100 (easy), by the length of sentences and words. */
const FORMULAS: Record<string, (perSentence: number, perWord: number) => number> = {
  en: (perSentence, perWord) => 206.835 - 1.015 * perSentence - 84.6 * perWord,
  es: (perSentence, perWord) => 206.84 - 1.02 * perSentence - 60 * perWord
}

/** Null where there is no measure for the language, or the language isn't known. */
export function readingEase(m: Measure, language: string | null): number | null {
  const formula = FORMULAS[base(language)]
  if (!formula || !m.words) return null
  return Math.round(Math.min(100, Math.max(0, formula(m.words / Math.max(1, m.sentences), m.syllables / m.words))))
}

export interface TextFacts {
  words: number | null
  ease: number | null
  /** The stored text stops before the end of the book, so it is longer than this. */
  partial: boolean
}

/** Counted once per reading of a book's file; a changed file is read again and has a new time. */
const known = new Map<string, TextFacts>()
const KEEP = 500

/** How long a book is and how easy it reads, from its text as search has it. */
export async function textFacts(access: Access, workId: string): Promise<TextFacts> {
  const none: TextFacts = { words: null, ease: null, partial: false }
  const rows = await BookTextFile.findAll({ where: { workId, status: 'done' }, order: [['passages', 'DESC'], ['id', 'ASC']] })
  for (const row of rows) {
    const file = await File.findByPk(row.get('fileId') as string, { attributes: ['holdingId'] })
    const holding = file && (await Holding.findByPk(file.get('holdingId') as string, { attributes: ['libraryId'], include: [{ model: Edition, as: 'edition', attributes: ['language'] }] }))
    if (!holding || !holdingAllowed(access, holding.get('libraryId') as string | null)) continue
    const work = await Work.findByPk(workId, { attributes: ['language'] })
    const language = ((holding.get('edition') as Edition | undefined)?.get('language') as string | null) ?? (work?.get('language') as string | null) ?? null
    const key = [row.get('id'), +new Date(row.get('indexedAt') as Date), language].join()
    const before = known.get(key)
    if (before) return before
    const total: Measure = { words: 0, sentences: 0, syllables: 0 }
    const passages = (await BookText.findAll({ attributes: ['text'], where: { textFileId: row.get('id') }, raw: true })) as unknown as { text: string }[]
    for (const p of passages) {
      const m = measure(p.text, language)
      for (const part of ['words', 'sentences', 'syllables'] as const) total[part] += m[part]
    }
    const facts = { words: total.words, ease: readingEase(total, language), partial: (row.get('passages') as number) >= MAX_PASSAGES }
    known.set(key, facts)
    if (known.size > KEEP) known.delete(known.keys().next().value!)
    return facts
  }
  return none
}
