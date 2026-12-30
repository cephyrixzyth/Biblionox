import { asWritten } from '../readers/chinese'

/** Spaces as the alignment counts them: any run of whitespace is one space; soft hyphens vanish. */
function normalise(s: string): string {
  return s.replace(/­/g, '').replace(/\s+/g, ' ').trim()
}

interface Point {
  node: Text
  offset: number
}

/**
 * Finds sentences in a chapter document as DOM ranges, without changing the document. Sentences
 * are looked for in order, each after the previous one, so repeated phrases land in the right
 * place. A sentence that can't be found is skipped and the search continues after the last hit.
 */
export function locateSentences(doc: Document, sentences: { id: string; text: string }[]): Map<string, Range> {
  const body = doc.body ?? doc.documentElement
  const points: Point[] = []
  let flat = ''
  let lastSpace = true
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => {
      const tag = n.parentElement?.localName
      return tag === 'script' || tag === 'style' ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
    }
  })
  // Build one flattened string with a map from each character back to its text node.
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const data = asWritten(n)
    for (let i = 0; i < data.length; i++) {
      const ch = data[i]
      if (ch === '­') continue
      if (/\s/.test(ch)) {
        if (lastSpace) continue
        flat += ' '
        lastSpace = true
      } else {
        flat += ch
        lastSpace = false
      }
      points.push({ node: n, offset: i })
    }
  }

  const ranges = new Map<string, Range>()
  let from = 0
  for (const s of sentences) {
    const needle = normalise(s.text)
    if (!needle) continue
    const at = flat.indexOf(needle, from)
    if (at < 0) continue
    const start = points[at]
    const end = points[at + needle.length - 1]
    const range = doc.createRange()
    range.setStart(start.node, start.offset)
    range.setEnd(end.node, end.offset + 1)
    ranges.set(s.id, range)
    from = at + needle.length
  }
  return ranges
}
