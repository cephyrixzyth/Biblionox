import { skippedAloud } from './readaloud'

export interface SpeedWord {
  text: string
  /** Where the word is on the page. */
  range(): Range
}

const BLOCK = /^(p|div|h[1-6]|li|dd|dt|blockquote|pre|td|th|tr|section|article|figure|figcaption|br|hr|body|header|footer|aside)$/i

/** A chapter's words in reading order. One split by markup (a dropped capital, say) stays whole. */
export function wordsOf(doc: Document): SpeedWord[] {
  const pieces: { node: Text; start: number }[] = []
  let text = ''
  const walk = (parent: Node) => {
    for (let n = parent.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3 || n.nodeType === 4) {
        pieces.push({ node: n as Text, start: text.length })
        text += n.nodeValue ?? ''
      } else if (n.nodeType === 1) {
        const el = n as Element
        if (/^(script|style|template|rt|rp)$/i.test(el.localName) || skippedAloud(el)) continue
        const block = BLOCK.test(el.localName)
        if (block) text += '\n'
        walk(el)
        if (block) text += '\n'
      }
    }
  }
  if (doc.body) walk(doc.body)

  let at = 0
  // Words come in order, so the piece each is in is looked for from the last one on.
  const place = (offset: number, end: boolean) => {
    while (at + 1 < pieces.length && (end ? pieces[at + 1].start < offset : pieces[at + 1].start <= offset)) at++
    return { node: pieces[at].node, offset: Math.min(offset - pieces[at].start, pieces[at].node.length) }
  }
  return [...text.matchAll(/\S+/g)].map((m) => {
    const from = place(m.index, false)
    const to = place(m.index + m[0].length, true)
    return {
      text: m[0],
      range() {
        const r = doc.createRange()
        r.setStart(from.node, from.offset)
        r.setEnd(to.node, to.offset)
        return r
      }
    }
  })
}

/** The first word at or after where a range starts. */
export function wordAt(words: SpeedWord[], range: Range): number {
  let low = 0
  let high = words.length
  while (low < high) {
    const mid = (low + high) >> 1
    // Below zero: the word starts before the range does.
    if (words[mid].range().compareBoundaryPoints(Range.START_TO_START, range) < 0) low = mid + 1
    else high = mid
  }
  return Math.min(low, Math.max(0, words.length - 1))
}

/** How long a word stays, in milliseconds: longer for a long word and where a voice would pause. */
export function holdFor(word: string, perMinute: number): number {
  const beat = 60_000 / perMinute
  const letters = word.replace(/[^\p{L}\p{N}]/gu, '').length
  const pause = /[.!?…。！？]["'”’»)\]]*$/.test(word) ? 1.2 : /[,;:—–、]["'”’»)\]]*$/.test(word) ? 0.6 : 0
  return Math.round(beat * (1 + Math.max(0, letters - 8) * 0.08 + pause))
}

/** The letter the eye settles on, a little left of the middle. */
export function pivotOf(word: string): number {
  const n = word.length
  return n <= 1 ? 0 : n <= 5 ? 1 : n <= 9 ? 2 : n <= 13 ? 3 : 4
}
