import type { AnnotationKind } from '../model/annotations.js'

/** The most JSON one annotation may carry: room for a densely handwritten page. */
export const MAX_DATA_BYTES = 2_000_000
const MAX_RECTS = 2000
const MAX_STROKES = 5000
const STYLES = ['highlight', 'underline', 'squiggly', 'strikethrough']
const COLOR = /^#[0-9a-f]{6}$/i

const bad = (why: string): never => {
  throw new Error(`Annotation data: ${why}`)
}

// One decimal of a PDF point is far finer than a screen shows, and keeps the JSON short.
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e6 ? Math.round(v * 10) / 10 : bad('expected a number'))

const numbers = (v: unknown, length?: number) => {
  if (!Array.isArray(v) || (length !== undefined && v.length !== length)) return bad('expected a list of numbers')
  return v.map(num)
}

/**
 * Checks and tidies the page geometry a reader sends with a mark. Positions are in PDF points
 * from the top-left corner of the page as shown, so they hold at any zoom and on any screen:
 *  - highlight: { rects: [[x, y, width, height], ...] }, with a style when it isn't a plain one;
 *               in an ebook the style comes alone
 *  - note:      { at: [x, y] }
 *  - drawing:   { strokes: [{ color, width, tool, points: [x, y, x, y, ...], pressure: [0..1 per point] }, ...] }
 * Each may also carry size: [width, height], the page size the positions were measured on.
 * Returns the JSON to store, or null when there is nothing to keep.
 */
export function cleanAnnotationData(kind: AnnotationKind, raw: unknown): string | null {
  if (raw == null || raw === '') return null
  let input: unknown = raw
  if (typeof raw === 'string') {
    if (raw.length > MAX_DATA_BYTES) bad('too large')
    try {
      input = JSON.parse(raw)
    } catch {
      bad('not JSON')
    }
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) bad('expected an object')
  const d = input as Record<string, unknown>
  const out: Record<string, unknown> = {}
  if (d.size !== undefined) out.size = numbers(d.size, 2)
  if (kind === 'highlight') {
    if (d.style !== undefined && !STYLES.includes(d.style as string)) bad(`style is one of ${STYLES.join(', ')}`)
    if (d.style && d.style !== 'highlight') out.style = d.style
    // In an ebook the place is in the locator, so the style can come alone.
    if (d.style && d.rects === undefined) return out.style ? JSON.stringify(out) : null
    if (!Array.isArray(d.rects) || !d.rects.length || d.rects.length > MAX_RECTS) bad('a highlight needs 1 to 2000 rects')
    out.rects = (d.rects as unknown[]).map((r) => numbers(r, 4))
  } else if (kind === 'note' || kind === 'bookmark') {
    if (d.at === undefined) return null
    out.at = numbers(d.at, 2)
  } else {
    if (!Array.isArray(d.strokes) || d.strokes.length > MAX_STROKES) bad('a drawing needs up to 5000 strokes')
    out.strokes = (d.strokes as unknown[]).map((s) => {
      if (!s || typeof s !== 'object') return bad('expected a stroke')
      const stroke = s as Record<string, unknown>
      const points = numbers(stroke.points)
      if (points.length < 2 || points.length % 2) bad('a stroke needs x, y pairs')
      const color = typeof stroke.color === 'string' && COLOR.test(stroke.color) ? stroke.color.toLowerCase() : bad('a stroke needs a #rrggbb colour')
      const out: Record<string, unknown> = { color, width: Math.min(100, Math.max(0.1, num(stroke.width))), tool: stroke.tool === 'marker' ? 'marker' : 'pen', points }
      if (stroke.pressure !== undefined) {
        const pressure = numbers(stroke.pressure, points.length / 2)
        if (pressure.some((p) => p < 0 || p > 1)) bad('pressure runs from 0 to 1')
        out.pressure = (stroke.pressure as number[]).map((p) => Math.round(p * 100) / 100)
      }
      return out
    })
  }
  const text = JSON.stringify(out)
  if (text.length > MAX_DATA_BYTES) bad('too large')
  return text
}
