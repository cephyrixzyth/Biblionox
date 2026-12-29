/**
 * Paragraphs a person doesn't want to see, such as a site's name repeated in every chapter. They
 * stay in the page and are only not shown, so saved places and highlights stay where they are.
 */
const OFF = 'data-bnx-off'
export const CLEAN_UP_CSS = `[${OFF}] { display: none !important; }`

/** Whether an element has been cleaned away. */
export const cleanedAway = (el: Element) => el.hasAttribute(OFF)

export const MAX_CLEAN_UP = 2000
/** A paragraph longer than this is likely to be the story itself with the words somewhere in it. */
const LONGEST = 400
const BLOCKS = 'p, div, li, blockquote, dd, dt, h1, h2, h3, h4, h5, h6, center, pre, figcaption'

const plain = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase()

/** Looks for the lines written; * stands for anything. Null when there is nothing to look for. */
export function finderOf(lines: string): ((text: string) => boolean) | null {
  const wanted = lines
    .split('\n')
    .map(plain)
    // One or two letters would be in nearly every paragraph.
    .filter((l) => l.replace(/[*\s]/g, '').length > 2)
    .map((l) => l.split('*').filter(Boolean))
  if (!wanted.length) return null
  // Piece after piece from the left, so that no line, however many stars it has, takes long.
  return (text) =>
    wanted.some((pieces) => {
      let at = 0
      return pieces.every((piece) => {
        const found = text.indexOf(piece, at)
        at = found + piece.length
        return found >= 0
      })
    })
}

/** Takes away the paragraphs of an open chapter with any of these words in them, and brings back the others. */
export function cleanUp(doc: Document, lines: string): number {
  for (const el of doc.querySelectorAll(`[${OFF}]`)) el.removeAttribute(OFF)
  const wanted = finderOf(lines)
  if (!wanted || !doc.body) return 0
  let n = 0
  for (const el of doc.body.querySelectorAll(BLOCKS)) {
    if (el.querySelector(BLOCKS)) continue
    const text = plain(el.textContent ?? '')
    if (!text || text.length > LONGEST || !wanted(text)) continue
    el.setAttribute(OFF, '')
    n++
  }
  return n
}
