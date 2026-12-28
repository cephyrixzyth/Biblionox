/**
 * Makes the first letters of each word stand out. The page's own markup is left alone, because
 * highlights and saved places are found by it: the browser is told which letters to paint how.
 */
const START = 'bnx-word-start'
const REST = 'bnx-word-rest'

/** Needs both rules: not every browser paints a highlight's shadow, and all of them its colour. */
export const WORD_STARTS_CSS = `
  ::highlight(${START}) { text-shadow: 0.35px 0 currentColor, -0.35px 0 currentColor; }
  ::highlight(${REST}) { color: color-mix(in srgb, currentColor 74%, transparent); }
`

/** Scripts written as words of separate letters. */
const WORD = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}][\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{M}'’]*/gu

export const startLength = (letters: number) => (letters <= 3 ? Math.ceil(letters / 2) : Math.round(letters * 0.45))

interface Span {
  startContainer: Node
  startOffset: number
  endContainer: Node
  endOffset: number
}

export function wordStarts(doc: Document): { starts: Span[]; rests: Span[] } {
  const starts: Span[] = []
  const rests: Span[] = []
  if (!doc.body) return { starts, rests }
  const walker = doc.createTreeWalker(doc.body, 4 /* text */)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.parentElement?.closest('script, style, pre, code, svg, math')) continue
    for (const m of (n.nodeValue ?? '').matchAll(WORD)) {
      const cut = m.index + startLength(m[0].length)
      const end = m.index + m[0].length
      starts.push({ startContainer: n, startOffset: m.index, endContainer: n, endOffset: cut })
      if (cut < end) rests.push({ startContainer: n, startOffset: cut, endContainer: n, endOffset: end })
    }
  }
  return { starts, rests }
}

interface HighlightWindow extends Window {
  Highlight?: new (...ranges: unknown[]) => { add(range: unknown): void }
  StaticRange: new (init: Span) => StaticRange
  CSS: typeof CSS & { highlights?: Map<string, unknown> }
}

/** Whether this browser can paint letters without changing the page. */
export const canPaintStarts = () => typeof CSS !== 'undefined' && 'highlights' in CSS

/** Turns it on or off for one open chapter. Does nothing in a browser without highlights. */
export function paintWordStarts(doc: Document, on: boolean) {
  const win = doc.defaultView as HighlightWindow | null
  const highlights = win?.CSS?.highlights
  if (!win?.Highlight || !highlights) return
  highlights.delete(START)
  highlights.delete(REST)
  if (!on) return
  const { starts, rests } = wordStarts(doc)
  for (const [name, spans] of [[START, starts], [REST, rests]] as const) {
    const highlight = new win.Highlight()
    for (const s of spans) highlight.add(new win.StaticRange(s))
    highlights.set(name, highlight)
  }
}
