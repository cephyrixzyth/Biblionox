import type { Box } from './comic'

/**
 * Finds the panels of a comic page from the gutters between them, for reading panel by panel.
 * Works on a small copy of the page and gives up (returns none) whenever the result looks
 * doubtful, so a page that can't be cut cleanly is shown whole. Pure, apart from `panelsOf`.
 */

/** The page is looked at with its longer side at most this many pixels. */
const LOOK_AT = 600
const MAX_PANELS = 12
/** A piece with less than this share of the page is a caption or a stray mark, not a panel. */
const SLIVER = 0.02

interface Span {
  from: number
  to: number
}

/**
 * 1 for every pixel that differs from the page's own background, and for whatever such pixels
 * close in: the white inside of a framed panel is part of the panel, not a gutter.
 */
function inkOf(data: Uint8ClampedArray, width: number, height: number): Uint8Array {
  const edge: [number, number, number][] = []
  const rim = Math.max(1, Math.round(Math.min(width, height) * 0.02))
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x >= rim && x < width - rim && y >= rim && y < height - rim) {
        x = width - rim - 1
        continue
      }
      const i = (y * width + x) * 4
      edge.push([data[i], data[i + 1], data[i + 2]])
    }
  }
  const middle = (c: 0 | 1 | 2) => edge.map((e) => e[c]).sort((a, b) => a - b)[edge.length >> 1]
  const [r, g, b] = [middle(0), middle(1), middle(2)]
  const ink = new Uint8Array(width * height)
  const outside = new Uint8Array(width * height)
  for (let p = 0, i = 0; p < ink.length; p++, i += 4) {
    if (Math.max(Math.abs(data[i] - r), Math.abs(data[i + 1] - g), Math.abs(data[i + 2] - b)) > 32) ink[p] = 1
  }
  // Background that can be reached from the page's edge is gutter; the rest is closed in.
  const queue: number[] = []
  const reach = (p: number) => {
    if (ink[p] || outside[p]) return
    outside[p] = 1
    queue.push(p)
  }
  for (let x = 0; x < width; x++) {
    reach(x)
    reach((height - 1) * width + x)
  }
  for (let y = 0; y < height; y++) {
    reach(y * width)
    reach(y * width + width - 1)
  }
  while (queue.length) {
    const p = queue.pop()!
    const x = p % width
    if (x > 0) reach(p - 1)
    if (x < width - 1) reach(p + 1)
    if (p >= width) reach(p - width)
    if (p < width * (height - 1)) reach(p + width)
  }
  return outside.map((o) => 1 - o)
}

/** The stretches of rows (or columns) with something on them; a speck of dust in a gutter is allowed. */
function stretches(ink: Uint8Array, width: number, box: Box, along: 'rows' | 'columns'): Span[] {
  const rows = along === 'rows'
  const lines = rows ? box.height : box.width
  const across = rows ? box.width : box.height
  const dust = Math.min(3, Math.floor(across / 50))
  const out: Span[] = []
  let from = -1
  for (let line = 0; line <= lines; line++) {
    let marks = 0
    if (line < lines) {
      for (let k = 0; k < across && marks <= dust; k++) {
        marks += rows ? ink[(box.y + line) * width + box.x + k] : ink[(box.y + k) * width + box.x + line]
      }
    }
    if (marks > dust) {
      if (from < 0) from = line
    } else if (from >= 0) {
      out.push({ from, to: line })
      from = -1
    }
  }
  return out
}

const part = (box: Box, s: Span, along: 'rows' | 'columns'): Box =>
  along === 'rows' ? { x: box.x, y: box.y + s.from, width: box.width, height: s.to - s.from } : { x: box.x + s.from, y: box.y, width: s.to - s.from, height: box.height }

function cut(ink: Uint8Array, width: number, box: Box, rtl: boolean, depth: number, out: Box[]): void {
  const rows = stretches(ink, width, box, 'rows')
  const columns = stretches(ink, width, box, 'columns')
  if (!rows.length || !columns.length) return
  // A picture two pages wide is read a page at a time, not straight across.
  const middle = columns.length > 1 && depth === 0 && box.width > box.height * 1.1
  const along = rows.length > 1 && !middle ? 'rows' : columns.length > 1 ? 'columns' : null
  if (!along || depth >= 10) {
    out.push(part(part(box, { from: columns[0].from, to: columns[columns.length - 1].to }, 'columns'), { from: rows[0].from, to: rows[rows.length - 1].to }, 'rows'))
    return
  }
  let pieces = along === 'rows' ? rows : columns
  if (middle) {
    // Cut once, at the gutter nearest the fold.
    const centre = box.width / 2
    const gaps = columns.slice(1).map((c, i) => ({ at: (columns[i].to + c.from) / 2, i }))
    const fold = gaps.reduce((a, b) => (Math.abs(b.at - centre) < Math.abs(a.at - centre) ? b : a))
    if (Math.abs(fold.at - centre) < box.width * 0.05) {
      pieces = [
        { from: columns[0].from, to: columns[fold.i].to },
        { from: columns[fold.i + 1].from, to: columns[columns.length - 1].to }
      ]
    } else if (rows.length > 1) {
      for (const s of rows) cut(ink, width, part(box, s, 'rows'), rtl, depth + 1, out)
      return
    }
  }
  if (along === 'columns' && rtl) pieces = pieces.slice().reverse()
  for (const s of pieces) cut(ink, width, part(box, s, along), rtl, depth + 1, out)
}

const area = (b: Box) => b.width * b.height

/** The panels in reading order, in shares of the page (0 to 1). Empty when the page is best shown whole. */
export function findPanels(data: Uint8ClampedArray, width: number, height: number, rtl: boolean): Box[] {
  const ink = inkOf(data, width, height)
  const found: Box[] = []
  cut(ink, width, { x: 0, y: 0, width, height }, rtl, 0, found)
  const page = width * height
  const panels = found.filter((b) => area(b) >= page * SLIVER)
  if (panels.length < 2 || panels.length > MAX_PANELS) return []
  if (panels.some((b) => area(b) > page * 0.8)) return []
  // Anything of weight that would be passed over means the cut went wrong.
  let all = 0
  for (const v of ink) all += v
  let covered = 0
  for (const b of panels) for (let y = b.y; y < b.y + b.height; y++) for (let x = b.x; x < b.x + b.width; x++) covered += ink[y * width + x]
  if (covered < all * 0.9) return []
  return panels.map((b) => ({ x: b.x / width, y: b.y / height, width: b.width / width, height: b.height / height }))
}

/** Reads the panels of a page picture; none if it can't be decoded or looked into. */
export async function panelsOf(url: string, rtl: boolean): Promise<Box[]> {
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const scale = Math.min(1, LOOK_AT / Math.max(img.naturalWidth, img.naturalHeight))
    const w = Math.max(1, Math.round(img.naturalWidth * scale))
    const h = Math.max(1, Math.round(img.naturalHeight * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return []
    ctx.drawImage(img, 0, 0, w, h)
    return findPanels(ctx.getImageData(0, 0, w, h).data, w, h, rtl)
  } catch {
    return []
  }
}

/** Where to draw the whole page so that one panel fills the screen, with a little of what is around it. */
export function panelView(panel: Box, natural: { width: number; height: number }, screen: { width: number; height: number }): Box {
  const w = panel.width * natural.width
  const h = panel.height * natural.height
  const whole = Math.min(screen.width / natural.width, screen.height / natural.height)
  // Never smaller than the page shown whole, nor so large that a tiny panel turns to mush.
  const scale = Math.max(whole, Math.min((screen.width * 0.96) / w, (screen.height * 0.96) / h, whole * 5))
  return {
    x: screen.width / 2 - (panel.x * natural.width + w / 2) * scale,
    y: screen.height / 2 - (panel.y * natural.height + h / 2) * scale,
    width: natural.width * scale,
    height: natural.height * scale
  }
}
