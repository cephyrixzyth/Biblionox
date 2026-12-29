/** A run of words as the PDF library gives it: where it starts, how wide it is and how large its letters are. */
export interface PdfRun {
  str: string
  transform: number[]
  width: number
  height: number
  hasEOL?: boolean
}
export interface FlowBlock {
  text: string
  heading: boolean
}
interface Line {
  text: string
  x: number
  end: number
  y: number
  size: number
}

const middle = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? 0

/** The runs put together line by line, in the order the page has them. */
function linesOf(runs: PdfRun[]): Line[] {
  const lines: Line[] = []
  let open: Line | null = null
  for (const run of runs) {
    const [x, y] = [run.transform[4], run.transform[5]]
    const size = run.height || Math.hypot(run.transform[2], run.transform[3])
    if (run.str) {
      // Raised and lowered letters, such as a note's number, are still on the line.
      if (open && (Math.abs(open.y - y) > Math.max(open.size, size) * 0.6 || x < open.end - open.size * 2)) open = null
      if (!open) lines.push((open = { text: '', x, end: x, y, size }))
      if (open.text && !/\s$/.test(open.text) && !/^\s/.test(run.str) && x - open.end > size * 0.18) open.text += ' '
      open.text += run.str
      open.end = Math.max(open.end, x + run.width)
      if (run.str.trim()) open.size = Math.max(open.size, size)
    }
    if (run.hasEOL) open = null
  }
  return lines.map((l) => ({ ...l, text: l.text.replace(/\s+/g, ' ').trim() })).filter((l) => l.text)
}

/**
 * The words of a PDF page as paragraphs that can be laid out at any width. A PDF only says where
 * each run of words sits, so paragraphs are told by the gaps, indents and short last lines.
 */
export function flowPage(runs: PdfRun[]): FlowBlock[] {
  let lines = linesOf(runs)
  if (lines.length > 1) {
    // The page number, on a line of its own at the top or bottom, belongs to the paper.
    const edges = [Math.max(...lines.map((l) => l.y)), Math.min(...lines.map((l) => l.y))]
    lines = lines.filter((l) => !(edges.includes(l.y) && /^\W*(\d{1,4}|[ivxlc]{1,7})\W*$/i.test(l.text)))
  }
  const size = middle(lines.map((l) => l.size))
  const gap = middle(lines.slice(1).map((l, i) => lines[i].y - l.y).filter((g) => g > 0))
  const width = middle(lines.map((l) => l.end - l.x))
  const out: (FlowBlock & { last: Line })[] = []
  for (const line of lines) {
    const block = out.at(-1)
    const last = block?.last
    const heading = line.size > size * 1.2 && line.text.length < 200
    const ended = !!last && /[.!?…:;"'”’»)\]]$/.test(last.text)
    // Up again on the page is the next column, where a sentence may go on.
    const nextColumn = !!last && line.y > last.y + size
    const starts =
      !last ||
      heading !== block!.heading ||
      (nextColumn
        ? ended
        : last.y - line.y > gap * 1.45 || line.x - last.x > size * 0.8 || (ended && last.end - last.x < width * 0.8 && Math.abs(line.x - last.x) < size * 0.8) || /^[•◦▪‣–—]\s/.test(line.text))
    if (starts) out.push({ text: line.text, heading, last: line })
    else {
      const cut = /\p{L}[-\u00ad\u2010]$/u.test(block!.text) && /^\p{Ll}/u.test(line.text)
      block!.text = cut ? block!.text.slice(0, -1) + line.text : `${block!.text} ${line.text}`
      block!.last = line
    }
  }
  return out.map(({ text, heading }) => ({ text, heading }))
}
