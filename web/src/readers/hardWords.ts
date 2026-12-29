import { api } from '../tools/api'

/**
 * A dotted line under the harder words of a page, with a short hint when one is pressed. Like the
 * stronger word starts, it is painted by the browser and leaves the page's own markup alone.
 */
const HARD = 'bnx-hard-word'
export const HARD_WORDS_CSS = `::highlight(${HARD}) { text-decoration: underline dotted from-font; text-decoration-color: color-mix(in srgb, currentColor 70%, transparent); }`

export const HARD_LEVELS = [0, 1, 2, 3] as const
export type HardLevel = (typeof HARD_LEVELS)[number]

const WORD = /[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*/gu

export interface Found {
  word: string
  node: Text
  from: number
  to: number
}

/**
 * The words of a chapter that could be hard. Names are left out: a word with a capital only counts
 * where the chapter also has it without one (or in German, which gives every noun a capital).
 */
export function wordsOf(doc: Document, language: string): Found[] {
  const out: Found[] = []
  if (!doc.body) return out
  const walker = doc.createTreeWalker(doc.body, 4 /* text */)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.parentElement?.closest('script, style, pre, code, svg, math, rt, a')) continue
    for (const m of (n.nodeValue ?? '').matchAll(WORD)) if (m[0].length > 3) out.push({ word: m[0], node: n as Text, from: m.index, to: m.index + m[0].length })
  }
  const small = new Set(out.map((f) => f.word).filter((w) => w === w.toLowerCase()))
  const german = language.toLowerCase().startsWith('de')
  return out.map((f) => ({ ...f, word: f.word.toLowerCase() })).filter((f) => german || small.has(f.word))
}

/** What is hard on each open chapter. */
const shown = new WeakMap<Document, { found: Found[]; hints: Record<string, string> }>()
/** The latest wish for each chapter, so a slow answer to an older one is dropped. */
const wanted = new WeakMap<Document, string>()

interface HighlightWindow extends Window {
  Highlight?: new (...ranges: unknown[]) => { add(range: unknown): void }
  StaticRange: typeof StaticRange
  CSS: typeof CSS & { highlights?: Map<string, unknown> }
}

/** Marks the hard words of one open chapter, or takes the marks away with level 0. False when the library has too few books to judge by. */
export async function markHardWords(doc: Document, level: HardLevel, language: string): Promise<boolean> {
  const wish = `${level} ${language}`
  if (wanted.get(doc) === wish) return true
  wanted.set(doc, wish)
  const win = doc.defaultView as HighlightWindow | null
  const highlights = win?.CSS?.highlights
  if (!win?.Highlight || !highlights) return true
  highlights.delete(HARD)
  shown.delete(doc)
  if (!level) return true
  const all = wordsOf(doc, language)
  const words = [...new Set(all.map((f) => f.word))].slice(0, 5000)
  if (!words.length) return true
  let answer: { ready: boolean; words: Record<string, string> }
  try {
    answer = await api('/reading/hard-words', 'POST', { words, language, level })
  } catch {
    // Offline, say: the book reads on without hints, and the next look asks again.
    if (wanted.get(doc) === wish) wanted.delete(doc)
    return true
  }
  if (wanted.get(doc) !== wish || !doc.defaultView) return true
  const found = all.filter((f) => Object.hasOwn(answer.words, f.word))
  const highlight = new win.Highlight()
  for (const f of found) highlight.add(new win.StaticRange({ startContainer: f.node, startOffset: f.from, endContainer: f.node, endOffset: f.to }))
  highlights.set(HARD, highlight)
  shown.set(doc, { found, hints: answer.words })
  return answer.ready
}

/** The hard word at this point of a chapter's page, with its hint and where it stands. */
export function hardWordAt(doc: Document, x: number, y: number): { word: string; hint: string; box: DOMRect } | null {
  const here = shown.get(doc)
  if (!here?.found.length) return null
  const spot = doc.caretPositionFromPoint?.(x, y)
  const range = spot ? null : doc.caretRangeFromPoint?.(x, y)
  const node = spot?.offsetNode ?? range?.startContainer
  const offset = spot?.offset ?? range?.startOffset ?? -1
  const f = here.found.find((w) => w.node === node && w.from <= offset && offset <= w.to)
  if (!f) return null
  const whole = doc.createRange()
  whole.setStart(f.node, f.from)
  whole.setEnd(f.node, f.to)
  // The nearest letter is given even for a press well beside the text.
  const box = [...whole.getClientRects()].find((r) => x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 4 && y <= r.bottom + 4)
  return box ? { word: f.word, hint: here.hints[f.word], box } : null
}
