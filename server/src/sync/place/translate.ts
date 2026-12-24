import { elementsOf, firstText, isEl, isTxt, type El, type Node, type Txt } from './xhtml.js'

/**
 * The same spot in a chapter, written the two ways readers write it.
 *
 * The web and phone readers use an EPUB CFI: "epubcfi(/6/8!/4/2/6/1:23)" is the fourth chapter,
 * then child numbers down from the page's root (even for elements, odd for the text between
 * them), then a character count.
 *
 * KOReader uses a path of element names: "/body/DocFragment[4]/body/div/p[3]/text()[2].23" is the
 * fourth chapter, then names with their number among same-named siblings, then a character count.
 *
 * The two count text differently. KOReader throws away text that is only spaces and line breaks
 * where the page layout would never show it, squeezes each run of spaces and line breaks down to
 * one space, and counts whole characters; a CFI counts the file's text as written, in UTF-16
 * units. The rules below follow what KOReader does for ordinary books. They go by each element's
 * usual layout and don't read the book's style sheets, so a book that restyles its elements
 * heavily can land a line or two away, in the same paragraph.
 */

/** A spot in one chapter: an element, or a character in one run of text. */
export interface Spot {
  el: El
  text?: Txt
  /** Offset into `text.text`, in UTF-16 units. */
  offset?: number
}

// Elements laid out as blocks unless a style sheet says otherwise. Everything else sits in a line of text.
const BLOCK = new Set(
  'address article aside blockquote body caption center col colgroup dd details dir div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr html li main menu nav ol p pre section summary table tbody td tfoot th thead tr ul'.split(' ')
)
// Wrappers older KOReader versions wrote into their paths; they aren't in the book's file.
const BOXES = new Set(['autoBoxing', 'tabularBox', 'floatBox', 'inlineBox', 'pseudoElem'])

const isBlock = (n: Node | undefined) => isEl(n) && BLOCK.has(n.name)
const blank = (t: Txt) => /^[ \t\n\r]*$/.test(t.text)
const isSpace = (c: number) => c === 32 || c === 9 || c === 10 || c === 13

function inPre(el: El | null): boolean {
  for (let e = el; e; e = e.parent) if (e.name === 'pre') return true
  return false
}

/** The runs of text KOReader keeps under an element, in order: the ones "text()[n]" counts. */
export function keptTexts(el: El): Txt[] {
  const texts = el.kids.filter(isTxt)
  if (inPre(el)) return texts
  const block = BLOCK.has(el.name)
  const mixed = el.kids.some(isBlock)
  const out: Txt[] = []
  let started = false
  el.kids.forEach((k, i) => {
    if (isEl(k) || !blank(k)) {
      started = true
      if (isTxt(k)) out.push(k)
      return
    }
    // Blank text before anything else in a block is dropped as the file is read.
    if (block && !started) return
    // Among blocks, blank text only survives between two things that sit in a line.
    if (mixed) {
      const prev = el.kids[i - 1]
      const next = el.kids[i + 1]
      if (!prev || !next || isBlock(prev) || isBlock(next)) return
    }
    started = true
    out.push(k)
  })
  return out
}

/** KOReader's character count for a UTF-16 offset into a run of text. */
export function toKoreaderOffset(text: string, offset: number, pre: boolean): number {
  let count = 0
  let spaced = false
  for (let i = 0; i < Math.min(offset, text.length); ) {
    const c = text.codePointAt(i)!
    if (pre || !isSpace(c)) {
      count++
      spaced = false
    } else {
      if (!spaced) count++
      spaced = true
    }
    i += c > 0xffff ? 2 : 1
  }
  return count
}

/** The UTF-16 offset of KOReader's nth character in a run of text. */
export function fromKoreaderOffset(text: string, n: number, pre: boolean): number {
  let count = 0
  let spaced = false
  let i = 0
  while (i < text.length) {
    const c = text.codePointAt(i)!
    const counts = pre || !isSpace(c) || !spaced
    if (counts && count === n) return i
    if (counts) count++
    spaced = !pre && isSpace(c)
    i += c > 0xffff ? 2 : 1
  }
  return text.length
}

const bodyOf = (root: El) => elementsOf(root).find((e) => e.name === 'body') ?? null

// ---------------------------------------------------------------------------------------------
// CFI

export interface ParsedCfi {
  /** The chapter's place in the reading order, from 0. */
  spine: number
  /** Steps inside the chapter, from the page's root element. */
  steps: { index: number; offset?: number }[]
}

/**
 * Reads a CFI. A range ("parent,start,end", which is what a reader reports for the page on
 * screen) is read as its start. Bracketed notes such as ids are skipped; the numbers are enough.
 */
export function parseCfi(cfi: string): ParsedCfi | null {
  const inner = /^epubcfi\((.*)\)$/.exec(cfi.trim())?.[1]
  if (!inner) return null
  // Drop [..] notes, where "^" escapes the next character.
  let plain = ''
  let depth = 0
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i]
    if (c === '^') {
      i++
      if (!depth) plain += inner[i] ?? ''
    } else if (c === '[') depth++
    else if (c === ']') depth = Math.max(0, depth - 1)
    else if (!depth) plain += c
  }
  const [parent, start] = plain.split(',')
  const path = parent + (start ?? '')
  const parts = path.split('!')
  if (parts.length < 2) return null
  const read = (part: string) => [...part.matchAll(/\/(\d+)(?::(\d+))?/g)].map((m) => ({ index: Number(m[1]), ...(m[2] !== undefined ? { offset: Number(m[2]) } : {}) }))
  const top = read(parts[0])
  const spineStep = top.at(-1)
  if (top.length < 2 || !spineStep || spineStep.index < 2 || spineStep.index % 2) return null
  // A chapter that is itself reached through another document isn't something an EPUB reader makes.
  return { spine: spineStep.index / 2 - 1, steps: read(parts[1]) }
}

/** Follows a CFI's steps down a chapter. Steps that point past what is there stop at the nearest thing that is. */
export function spotFromCfi(root: El, steps: ParsedCfi['steps']): Spot {
  let el = root
  for (const step of steps) {
    const els = elementsOf(el)
    if (step.index % 2 === 0) {
      const next = els[step.index / 2 - 1]
      if (!next) break
      el = next
      continue
    }
    // The text between two child elements, counted as one piece however the file splits it.
    const before = (step.index - 1) / 2
    if (before > els.length) break
    const start = before === 0 ? 0 : el.kids.indexOf(els[before - 1]) + 1
    let left = step.offset ?? 0
    let last: Txt | undefined
    for (let i = start; i < el.kids.length && isTxt(el.kids[i]); i++) {
      last = el.kids[i] as Txt
      if (left <= last.text.length) return { el, text: last, offset: left }
      left -= last.text.length
    }
    if (last) return { el, text: last, offset: last.text.length }
    // No text there: the element that follows, or the parent.
    return { el: els[before] ?? el }
  }
  return { el }
}

/** Writes a spot as CFI steps inside its chapter, such as "/4/2/6/1:23". */
export function cfiSteps(root: El, spot: Spot): string {
  let out = ''
  if (spot.text) {
    const kids = spot.el.kids
    const at = kids.indexOf(spot.text)
    let offset = spot.offset ?? 0
    for (let i = at - 1; i >= 0 && isTxt(kids[i]); i--) offset += (kids[i] as Txt).text.length
    const before = kids.slice(0, at).filter(isEl).length
    out = `/${before * 2 + 1}:${offset}`
  }
  for (let e: El = spot.el; e !== root && e.parent; e = e.parent) out = `/${(elementsOf(e.parent).indexOf(e) + 1) * 2}${out}`
  return out
}

// ---------------------------------------------------------------------------------------------
// KOReader

export interface ParsedPath {
  /** The chapter's place in the reading order, from 0. */
  spine: number
  /** Steps inside the chapter's body. A step without a name is a run of text. */
  steps: { name?: string; n: number }[]
  /** The number after the final dot, when there is one. */
  offset?: number
}

/** Reads a KOReader path into an EPUB. Paths into other kinds of book have no chapters and give null. */
export function parseKoreaderPath(path: string): ParsedPath | null {
  const m = /^\/body\/DocFragment(?:\[(\d+)\])?(?:\/body)?((?:\/[^/.[\]]+(?:\(\))?(?:\[\d+\])?)*)(?:\.(\d+))?$/.exec(path.trim())
  if (!m) return null
  const steps: ParsedPath['steps'] = []
  for (const s of m[2].matchAll(/\/([^/.[\]()]+)(\(\))?(?:\[(\d+)\])?/g)) {
    const n = s[3] ? Number(s[3]) : 1
    if (s[2]) {
      if (s[1] !== 'text') return null
      steps.push({ n })
    } else if (!BOXES.has(s[1])) steps.push({ name: s[1], n })
  }
  return { spine: m[1] ? Number(m[1]) - 1 : 0, steps, ...(m[3] !== undefined ? { offset: Number(m[3]) } : {}) }
}

/** Follows a KOReader path down a chapter. A step that isn't there stops at the last one that was. */
export function spotFromKoreaderPath(root: El, parsed: ParsedPath): Spot | null {
  let el = bodyOf(root)
  if (!el) return null
  for (const step of parsed.steps) {
    if (step.name === undefined) {
      const texts = keptTexts(el)
      const text = texts[step.n - 1] ?? texts.at(-1)
      if (!text) break
      const exact = texts[step.n - 1] === text
      return { el, text, offset: exact ? fromKoreaderOffset(text.text, parsed.offset ?? 0, inPre(el)) : text.text.length }
    }
    const next: El | undefined = elementsOf(el).filter((e) => e.name === step.name)[step.n - 1]
    if (!next) break
    el = next
  }
  return { el }
}

/** Writes a spot as a KOReader path. `chapters` is how many the book has, which decides whether the chapter gets a number. */
export function koreaderPath(root: El, spot: Spot, spine: number, chapters: number): string | null {
  const body = bodyOf(root)
  if (!body) return null
  let el = spot.el
  let inBody = false
  for (let e: El | null = el; e; e = e.parent) if (e === body) inBody = true
  let text = spot.text
  let offset = spot.offset ?? 0
  if (!inBody) {
    el = body
    text = undefined
  }
  // KOReader reports the top of its page as a character in a run of text, so an element becomes its first text.
  if (!text) {
    const first = firstText(el)
    if (first) {
      text = first
      offset = 0
      el = first.parent
    }
  }
  let out = ''
  if (text) {
    let kept = keptTexts(el)
    if (!kept.includes(text)) {
      // KOReader doesn't have this blank text. Use what follows it, or the element.
      const kids = el.kids
      const after = kids.slice(kids.indexOf(text) + 1).map(firstText).find((t) => t && keptTexts(t.parent).includes(t))
      if (after) {
        text = after
        el = after.parent
        kept = keptTexts(el)
        offset = 0
      } else text = undefined
    }
    if (text) out = `/text()${kept.length > 1 ? `[${kept.indexOf(text) + 1}]` : ''}.${toKoreaderOffset(text.text, offset, inPre(el))}`
  }
  for (let e = el; e !== body && e.parent; e = e.parent) {
    const same = elementsOf(e.parent).filter((s) => s.name === e.name)
    out = `/${e.name}${same.length > 1 ? `[${same.indexOf(e) + 1}]` : ''}${out}`
  }
  return `/body/DocFragment${chapters > 1 ? `[${spine + 1}]` : ''}/body${out}`
}
