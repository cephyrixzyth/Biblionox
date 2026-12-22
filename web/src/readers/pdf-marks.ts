import type { Annotation, InkStroke } from '@biblionox/api-client'

/**
 * Geometry for marks on a PDF page: highlights, pinned notes and pen strokes. Everything is in
 * PDF points from the top-left corner of the page as shown, so marks hold at any zoom. No DOM in
 * here, so the phone reader can share it.
 */

export type Rect = [number, number, number, number]
export type MarkTool = 'none' | 'highlight' | 'note' | 'pen' | 'marker' | 'eraser'

export const MARK_COLORS = ['#f5c542', '#4caf50', '#1d6fd8', '#e0559a', '#d33a2c', '#1f1f1f'] as const
/** Line widths in points for the small, medium and large sizes. */
export const PEN_WIDTHS = [1, 2, 4] as const
export const MARKER_WIDTHS = [8, 14, 20] as const
export const MARKER_OPACITY = 0.4
export const HIGHLIGHT_OPACITY = 0.38

/** "page:12" → 12 (1-based); anything else → null. */
export function pageFromLocator(locator: string | null | undefined): number | null {
  const m = /^page:(\d+)$/.exec(locator ?? '')
  return m ? Number(m[1]) : null
}

/** Each page of a copy has one drawing; saving under this key replaces it. */
export const inkKey = (holdingId: string, page: number) => `ink:${holdingId}:${page}`

const round = (n: number) => Math.round(n * 10) / 10

function segmentDistance(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax
  const dy = by - ay
  const len = dx * dx + dy * dy
  const t = len ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / len)) : 0
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

/**
 * Drops the points a line doesn't need (Ramer-Douglas-Peucker). A pen reports hundreds of
 * points a second; a tenth of them draw the same line.
 */
export function simplify(points: number[], tolerance = 0.25): number[] {
  const n = points.length / 2
  if (n <= 2) return points.map(round)
  const keep = new Uint8Array(n)
  keep[0] = keep[n - 1] = 1
  const stack: [number, number][] = [[0, n - 1]]
  while (stack.length) {
    const [a, b] = stack.pop()!
    let worst = 0
    let at = -1
    for (let i = a + 1; i < b; i++) {
      const d = segmentDistance(points[i * 2], points[i * 2 + 1], points[a * 2], points[a * 2 + 1], points[b * 2], points[b * 2 + 1])
      if (d > worst) {
        worst = d
        at = i
      }
    }
    if (worst > tolerance) {
      keep[at] = 1
      stack.push([a, at], [at, b])
    }
  }
  const out: number[] = []
  for (let i = 0; i < n; i++) if (keep[i]) out.push(round(points[i * 2]), round(points[i * 2 + 1]))
  return out
}

/** An SVG path through the points, curved through the midpoints so handwriting looks written, not plotted. */
export function strokePath(points: number[]): string {
  const n = points.length / 2
  if (!n) return ''
  // A tap: a zero-length line, which round line caps draw as a dot.
  if (n === 1) return `M${points[0]} ${points[1]}l0 0`
  let d = `M${points[0]} ${points[1]}`
  for (let i = 1; i < n - 1; i++) {
    const x = points[i * 2]
    const y = points[i * 2 + 1]
    d += `Q${x} ${y} ${round((x + points[i * 2 + 2]) / 2)} ${round((y + points[i * 2 + 3]) / 2)}`
  }
  return `${d}L${points[n * 2 - 2]} ${points[n * 2 - 1]}`
}

/** Whether a point is within reach of a stroke: what the eraser asks. */
export function hitStroke(stroke: InkStroke, x: number, y: number, reach: number): boolean {
  const p = stroke.points
  const near = reach + stroke.width / 2
  if (p.length === 2) return Math.hypot(x - p[0], y - p[1]) <= near
  for (let i = 0; i + 3 < p.length; i += 2) if (segmentDistance(x, y, p[i], p[i + 1], p[i + 2], p[i + 3]) <= near) return true
  return false
}

export const hitRects = (rects: Rect[], x: number, y: number) => rects.some(([rx, ry, w, h]) => x >= rx && x <= rx + w && y >= ry && y <= ry + h)

/**
 * A text selection comes back as many small boxes, some repeated. Joins the ones on the same
 * line into one box per line.
 */
export function mergeRects(rects: Rect[]): Rect[] {
  const sorted = rects.filter((r) => r[2] > 0.5 && r[3] > 0.5).sort((a, b) => a[1] + a[3] / 2 - (b[1] + b[3] / 2) || a[0] - b[0])
  const lines: Rect[] = []
  for (const [x, y, w, h] of sorted) {
    const last = lines[lines.length - 1]
    const mid = y + h / 2
    // Same line: this box's middle sits inside the line so far, and it starts no further than a few spaces past its end.
    if (last && mid > last[1] && mid < last[1] + last[3] && x <= last[0] + last[2] + h) {
      const right = Math.max(last[0] + last[2], x + w)
      const bottom = Math.max(last[1] + last[3], y + h)
      last[0] = Math.min(last[0], x)
      last[1] = Math.min(last[1], y)
      last[2] = right - last[0]
      last[3] = bottom - last[1]
    } else lines.push([x, y, w, h])
  }
  return lines.map((r) => r.map(round) as Rect)
}

/** The marks to show on one page of one copy. Marks made without a copy (imports) count for every copy. */
export function marksOnPage(all: Annotation[], holdingId: string, page: number): Annotation[] {
  return all.filter((a) => pageFromLocator(a.locator) === page && (!a.holdingId || a.holdingId === holdingId))
}

/** A page's strokes. A copy normally has one drawing per page; if two turned up, both are shown. */
export function strokesOf(marks: Annotation[]): InkStroke[] {
  return marks.filter((a) => a.kind === 'drawing').flatMap((a) => a.data?.strokes ?? [])
}
