import { readFile, writeFile } from 'node:fs/promises'
import { PDFDocument, PDFHexString, PDFString, type PDFPage, type PDFRef } from '@cantoo/pdf-lib'

/**
 * Writes a copy of a PDF with a person's highlights, pinned notes and handwriting in it, as
 * standard PDF annotations that other PDF apps show, print and can edit. The book's own file is
 * only read.
 *
 * Each annotation carries its own picture (an appearance stream) so it looks the same everywhere,
 * and the standard description beside it (quad points, ink list, contents) for apps that redraw.
 */

/** One mark as the reader saved it: see cleanAnnotationData for the shape of `data`. */
export interface PdfMark {
  id: string
  kind: string
  /** 1-based page number. */
  page: number
  color: string | null
  note: string | null
  data: MarkData | null
  /** ISO time. */
  updatedAt: string
}

interface Stroke {
  color: string
  width: number
  tool: 'pen' | 'marker'
  points: number[]
  pressure?: number[]
}

interface MarkData {
  size?: [number, number]
  rects?: [number, number, number, number][]
  at?: [number, number]
  strokes?: Stroke[]
}

// The same looks as the reader: web/src/readers/pdf-marks.ts and the .pdf-pin style.
const HIGHLIGHT_COLOR = '#f5c542'
const HIGHLIGHT_OPACITY = 0.38
const MARKER_OPACITY = 0.4
const PIN = 18
/** How far a quarter circle's control points sit from its ends, as a share of the radius. */
const K = 0.5523

/** Maps a point on the page as shown (x across, y down) to the PDF's own coordinates: [a b c d e f]. */
type Matrix = [number, number, number, number, number, number]

const n = (v: number) => String(Math.round(v * 100) / 100)
const apply = (m: Matrix, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]

function rgb(hex: string | null | undefined, fallback = HIGHLIGHT_COLOR): [number, number, number] {
  const h = /^#[0-9a-f]{6}$/i.test(hex ?? '') ? hex! : fallback
  return [1, 3, 5].map((i) => Math.round((parseInt(h.slice(i, i + 2), 16) / 255) * 1000) / 1000) as [number, number, number]
}

/**
 * The part of the page a reader shows, and how it is turned. Readers measure marks from the
 * top-left corner of that, after turning.
 */
function pageMatrix(page: PDFPage, size: [number, number] | undefined): Matrix {
  const media = page.getMediaBox()
  const crop = page.getCropBox()
  let x0 = Math.max(media.x, crop.x)
  let y0 = Math.max(media.y, crop.y)
  let x1 = Math.min(media.x + media.width, crop.x + crop.width)
  let y1 = Math.min(media.y + media.height, crop.y + crop.height)
  if (x1 <= x0 || y1 <= y0) [x0, y0, x1, y1] = [media.x, media.y, media.x + media.width, media.y + media.height]
  const turn = (((Math.round(page.getRotation().angle / 90) * 90) % 360) + 360) % 360
  const sideways = turn === 90 || turn === 270
  const shownW = sideways ? y1 - y0 : x1 - x0
  const shownH = sideways ? x1 - x0 : y1 - y0
  // Positions measured on another size of the same page (a zoomed unit, a re-made copy) are scaled to this one.
  const sx = size && size[0] > 0 ? shownW / size[0] : 1
  const sy = size && size[1] > 0 ? shownH / size[1] : 1
  if (turn === 90) return [0, sx, sy, 0, x0, y0]
  if (turn === 180) return [-sx, 0, 0, sy, x1, y0]
  if (turn === 270) return [0, -sx, -sy, 0, x1, y1]
  return [sx, 0, 0, -sy, x0, y1]
}

/** Collects the corners of what is drawn, to give the annotation its rectangle. */
class Bounds {
  private x0 = Infinity
  private y0 = Infinity
  private x1 = -Infinity
  private y1 = -Infinity
  constructor(private readonly m: Matrix) {}

  /** A box on the page as shown. */
  add(x: number, y: number, w: number, h: number) {
    for (const [px, py] of [
      [x, y],
      [x + w, y],
      [x, y + h],
      [x + w, y + h]
    ]) {
      const [X, Y] = apply(this.m, px, py)
      this.x0 = Math.min(this.x0, X)
      this.y0 = Math.min(this.y0, Y)
      this.x1 = Math.max(this.x1, X)
      this.y1 = Math.max(this.y1, Y)
    }
  }

  get rect() {
    return [this.x0, this.y0, this.x1, this.y1].map((v) => Math.round(v * 100) / 100)
  }
}

const circle = (x: number, y: number, r: number) =>
  `${n(x + r)} ${n(y)} m ` +
  `${n(x + r)} ${n(y + K * r)} ${n(x + K * r)} ${n(y + r)} ${n(x)} ${n(y + r)} c ` +
  `${n(x - K * r)} ${n(y + r)} ${n(x - r)} ${n(y + K * r)} ${n(x - r)} ${n(y)} c ` +
  `${n(x - r)} ${n(y - K * r)} ${n(x - K * r)} ${n(y - r)} ${n(x)} ${n(y - r)} c ` +
  `${n(x + K * r)} ${n(y - r)} ${n(x + r)} ${n(y - K * r)} ${n(x + r)} ${n(y)} c h `

/**
 * The curve the reader draws through a line's points after the first: bending at each point and
 * passing through the midpoints, so handwriting looks written, not plotted.
 */
function through(p: number[]): string {
  const count = p.length / 2
  let out = ''
  let cx = p[0]
  let cy = p[1]
  for (let i = 1; i < count - 1; i++) {
    const qx = p[i * 2]
    const qy = p[i * 2 + 1]
    const ex = (qx + p[i * 2 + 2]) / 2
    const ey = (qy + p[i * 2 + 3]) / 2
    // The reader's curve has one control point; a PDF curve has two.
    out += `${n(cx + (2 / 3) * (qx - cx))} ${n(cy + (2 / 3) * (qy - cy))} ${n(ex + (2 / 3) * (qx - ex))} ${n(ey + (2 / 3) * (qy - ey))} ${n(ex)} ${n(ey)} c `
    cx = ex
    cy = ey
  }
  return count > 1 ? `${out}${n(p[count * 2 - 2])} ${n(p[count * 2 - 1])} l ` : out
}

/** The filled outline of a line that is wider where the pen pressed harder, with round ends. */
function pressedOutline(p: number[], pressure: number[], width: number): string {
  const count = p.length / 2
  const half = (i: number) => Math.max(0.15, (width / 2) * (0.3 + 1.4 * (pressure[i] ?? 0.5)))
  if (count === 1) return circle(p[0], p[1], half(0))
  const left: number[] = []
  const right: number[] = []
  // The direction of travel at each end, for the round caps.
  const along: [number, number][] = []
  for (let i = 0; i < count; i++) {
    const a = Math.max(0, i - 1)
    const b = Math.min(count - 1, i + 1)
    const dx = p[b * 2] - p[a * 2]
    const dy = p[b * 2 + 1] - p[a * 2 + 1]
    const len = Math.hypot(dx, dy) || 1
    const h = half(i)
    const x = p[i * 2]
    const y = p[i * 2 + 1]
    left.push(x - (dy / len) * h, y + (dx / len) * h)
    right.unshift(x + (dy / len) * h, y - (dx / len) * h)
    if (i === 0 || i === count - 1) along.push([dx / len, dy / len])
  }
  // Half a circle from one side of the line's end to the other, bulging the way `d` points.
  const cap = (from: [number, number], to: [number, number], [dx, dy]: [number, number], h: number) => {
    const mid: [number, number] = [(from[0] + to[0]) / 2 + dx * h, (from[1] + to[1]) / 2 + dy * h]
    const side: [number, number] = [(from[0] - to[0]) / 2, (from[1] - to[1]) / 2]
    return (
      `${n(from[0] + K * dx * h)} ${n(from[1] + K * dy * h)} ${n(mid[0] + K * side[0])} ${n(mid[1] + K * side[1])} ${n(mid[0])} ${n(mid[1])} c ` +
      `${n(mid[0] - K * side[0])} ${n(mid[1] - K * side[1])} ${n(to[0] + K * dx * h)} ${n(to[1] + K * dy * h)} ${n(to[0])} ${n(to[1])} c `
    )
  }
  const l0: [number, number] = [left[0], left[1]]
  const lEnd: [number, number] = [left[count * 2 - 2], left[count * 2 - 1]]
  const r0: [number, number] = [right[0], right[1]]
  const rEnd: [number, number] = [right[count * 2 - 2], right[count * 2 - 1]]
  return (
    `${n(l0[0])} ${n(l0[1])} m ${through(left)}` +
    cap(lEnd, r0, along[1], half(count - 1)) +
    through(right) +
    cap(rEnd, l0, [-along[0][0], -along[0][1]], half(0)) +
    'h '
  )
}

/** The drawing operators for one line, and the box it covers. */
function strokeOps(s: Stroke, bounds: Bounds): string {
  const p = s.points
  const [r, g, b] = rgb(s.color, '#1f1f1f')
  const reach = s.width * (s.pressure ? 1 : 0.5) + 1
  for (let i = 0; i + 1 < p.length; i += 2) bounds.add(p[i] - reach, p[i + 1] - reach, reach * 2, reach * 2)
  const pressed = s.pressure && s.pressure.length * 2 === p.length
  if (pressed) return `${r} ${g} ${b} rg ${pressedOutline(p, s.pressure!, s.width)}f\n`
  // A tap: a dot as wide as the line.
  if (p.length === 2) return `${r} ${g} ${b} rg ${circle(p[0], p[1], s.width / 2)}f\n`
  return `${r} ${g} ${b} RG ${n(s.width)} w ${n(p[0])} ${n(p[1])} m ${through(p)}S\n`
}

export interface PdfExportOptions {
  /** Whose marks these are: shown as the author of each note. */
  author?: string
}

/** Adds the marks to a PDF held in memory and returns the new file. */
export async function addMarksToPdf(source: Uint8Array, marks: PdfMark[], options: PdfExportOptions = {}): Promise<{ bytes: Uint8Array; written: number }> {
  let doc: PDFDocument
  try {
    // The book's own details (title, author, dates) stay as they are.
    doc = await PDFDocument.load(source, { updateMetadata: false })
  } catch (first) {
    if (!/encrypt/i.test(String((first as Error).message))) throw new Error("This PDF couldn't be read, so a copy with your notes can't be made", { cause: first })
    try {
      // Many PDFs are locked against editing only, with no password to open them.
      doc = await PDFDocument.load(source, { updateMetadata: false, password: '' })
    } catch (locked) {
      throw new Error("This PDF is locked with a password, so a copy with your notes can't be made", { cause: locked })
    }
  }
  const ctx = doc.context
  const pages = doc.getPages()
  const author = options.author ? { T: PDFHexString.fromText(options.author) } : {}
  let written = 0

  /**
   * One annotation with its picture. `content` is drawn on the page as shown (x across, y down),
   * or straight in the PDF's own coordinates when `m` is null.
   */
  const annotate = (page: PDFPage, m: Matrix | null, bounds: Bounds, content: string, mark: PdfMark, key: string, extra: Record<string, unknown>, opacity?: { value: number; multiply: boolean }) => {
    const rect = bounds.rect
    const look = ctx.register(
      ctx.flateStream(`q ${m ? `${m.map(n).join(' ')} cm ` : ''}${opacity ? '/G gs ' : ''}1 J 1 j\n${content}Q`, {
        Type: 'XObject',
        Subtype: 'Form',
        // The picture is drawn in the page's own coordinates, so its box is the annotation's rectangle.
        BBox: rect,
        ...(opacity ? { Resources: { ExtGState: { G: { Type: 'ExtGState', ca: opacity.value, CA: opacity.value, ...(opacity.multiply ? { BM: 'Multiply' } : {}) } } } } : {})
      })
    )
    const when = new Date(mark.updatedAt)
    const ref: PDFRef = ctx.register(
      ctx.obj({
        Type: 'Annot',
        Rect: rect,
        // Printed as well as shown.
        F: 4,
        NM: PDFString.of(key),
        ...(Number.isNaN(when.getTime()) ? {} : { M: PDFString.fromDate(when) }),
        ...author,
        ...(mark.note ? { Contents: PDFHexString.fromText(mark.note) } : {}),
        ...extra,
        AP: { N: look },
        P: page.ref
      })
    )
    page.node.addAnnot(ref)
    written++
  }

  for (const mark of marks) {
    const page = pages[mark.page - 1]
    const d = mark.data
    if (!page || !d) continue
    const m = pageMatrix(page, d.size)
    if (mark.kind === 'highlight' && d.rects?.length) {
      const color = rgb(mark.color)
      const bounds = new Bounds(m)
      const quads: number[] = []
      let content = `${color.join(' ')} rg\n`
      for (const [x, y, w, h] of d.rects) {
        bounds.add(x, y, w, h)
        content += `${n(x)} ${n(y)} ${n(w)} ${n(h)} re\n`
        // Corners in reading order: top left, top right, bottom left, bottom right.
        quads.push(...apply(m, x, y), ...apply(m, x + w, y), ...apply(m, x, y + h), ...apply(m, x + w, y + h))
      }
      annotate(page, m, bounds, content + 'f\n', mark, mark.id, { Subtype: 'Highlight', C: color, CA: HIGHLIGHT_OPACITY, QuadPoints: quads.map((v) => Math.round(v * 100) / 100) }, { value: HIGHLIGHT_OPACITY, multiply: true })
    } else if ((mark.kind === 'note' || mark.kind === 'bookmark') && d.at && mark.note) {
      // PDF apps keep a note's icon upright and the same size however the page is turned or zoomed,
      // holding its top-left corner in place. So the icon is drawn unturned, from the corner that
      // puts its middle on the pin.
      const half = PIN / 2
      const [x, top] = apply(m, d.at[0] - half / Math.hypot(m[0], m[1]), d.at[1] - half / Math.hypot(m[2], m[3]))
      const y = top - PIN
      const bounds = new Bounds([1, 0, 0, 1, 0, 0])
      bounds.add(x, y, PIN, PIN)
      const line = (up: number) => `${n(x + 3.5)} ${n(y + up)} m ${n(x + PIN - 3.5)} ${n(y + up)} l S\n`
      const content =
        `0.961 0.773 0.259 rg 0.541 0.427 0.063 RG 0.8 w ${n(x + 0.4)} ${n(y + 0.4)} ${n(PIN - 0.8)} ${n(PIN - 0.8)} re B\n` +
        `0.361 0.278 0.031 RG 1.5 w 0 J\n${line(half - 3)}${line(half + 3)}`
      // 4 printed, 8 not zoomed, 16 not turned.
      annotate(page, null, bounds, content, mark, mark.id, { Subtype: 'Text', Name: 'Note', C: rgb(HIGHLIGHT_COLOR), F: 28 })
    } else if (mark.kind === 'drawing' && d.strokes?.length) {
      // Lines of one colour, width and pen go into one annotation, so an app that redraws it gets them right.
      const groups = new Map<string, Stroke[]>()
      for (const s of d.strokes) {
        if (!Array.isArray(s.points) || s.points.length < 2) continue
        const key = `${s.tool}|${s.color}|${s.width}`
        groups.set(key, [...(groups.get(key) ?? []), s])
      }
      let i = 0
      for (const strokes of groups.values()) {
        const first = strokes[0]
        const bounds = new Bounds(m)
        const content = strokes.map((s) => strokeOps(s, bounds)).join('')
        const marker = first.tool === 'marker'
        const ink = strokes.map((s) => {
          const out: number[] = []
          for (let k = 0; k + 1 < s.points.length; k += 2) out.push(...apply(m, s.points[k], s.points[k + 1]).map((v) => Math.round(v * 100) / 100))
          return out
        })
        annotate(
          page,
          m,
          bounds,
          content,
          { ...mark, note: null },
          `${mark.id}-${i++}`,
          { Subtype: 'Ink', C: rgb(first.color, '#1f1f1f'), InkList: ink, BS: { W: Math.round(first.width * Math.abs(m[0] || m[1]) * 100) / 100, LC: 1 }, ...(marker ? { CA: MARKER_OPACITY } : {}) },
          marker ? { value: MARKER_OPACITY, multiply: true } : undefined
        )
      }
    }
  }
  return { bytes: await doc.save(), written }
}

/**
 * Reads the book at `from` and writes the copy with marks to `to`. Runs in the file helper
 * thread (see offload), since a long PDF takes a while to read and write.
 */
export async function writeMarkedPdf(from: string, to: string, marks: PdfMark[], options: PdfExportOptions = {}): Promise<number> {
  const { bytes, written } = await addMarksToPdf(await readFile(from), marks, options)
  await writeFile(to, bytes)
  return written
}
