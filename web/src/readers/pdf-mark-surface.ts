import type { Annotation, InkStroke } from '@biblionox/api-client'
import { HIGHLIGHT_OPACITY, MARKER_OPACITY, MARK_COLORS, finishStroke, hitStroke, strokeOutline, strokePath, type MarkTool } from './pdf-marks'

/**
 * What has been marked on a PDF page, and the surface the pen, marker and eraser work on. Plain
 * DOM, so the browser reader and the phone app's reader page share it. Highlights and marker
 * lines sit in one drawing that darkens the page like real ink on paper; pen lines sit in
 * another on top, which also takes the pointer while a drawing tool is chosen.
 */

export interface SurfaceState {
  /** Page size in PDF points, and screen pixels per point. */
  size: { w: number; h: number }
  scale: number
  tool: MarkTool
  color: string
  width: number
  /** Off once a stylus is in use, so a resting hand moves the page instead of scribbling. */
  fingerDraws: boolean
  marks: Annotation[]
  strokes: InkStroke[]
  /** What a screen reader calls the drawing. */
  label: string
}

export interface SurfaceEvents {
  onStrokes: (next: InkStroke[]) => void
  /** A stylus touched the page. Answers true when that turns finger drawing off. */
  onStylus: () => boolean
  /** The note tool was tapped here. */
  onPoint: (x: number, y: number) => void
  /** What a finger moves while a stylus is in use. */
  scroller?: () => HTMLElement | null
}

const SVG = 'http://www.w3.org/2000/svg'

function el<K extends keyof SVGElementTagNameMap>(name: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG, name)
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v))
  return node
}

/** Dresses a path as a line: an even one, or a filled outline that swells where the pen pressed. */
function dress(path: SVGPathElement, s: InkStroke) {
  const opacity = s.tool === 'marker' ? MARKER_OPACITY : 1
  if (s.pressure) {
    for (const [k, v] of Object.entries({ d: strokeOutline(s.points, s.pressure, s.width), fill: s.color, stroke: 'none', opacity })) path.setAttribute(k, String(v))
  } else {
    const line = { d: strokePath(s.points), fill: 'none', stroke: s.color, 'stroke-width': s.width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', opacity }
    for (const [k, v] of Object.entries(line)) path.setAttribute(k, String(v))
  }
}

export class MarkSurface {
  private readonly under = el('svg', { class: 'pdf-marks under', 'aria-hidden': 'true' })
  private readonly ink = el('svg', { class: 'pdf-marks ink', role: 'img' })
  private readonly live = el('path', { d: '' })
  /** Finished lines keep their drawing between updates, so a full page isn't rebuilt for each new line. */
  private readonly drawn = new WeakMap<InkStroke, SVGPathElement>()
  private state: SurfaceState | null = null
  // Kept current between updates: two lines can end before the page is drawn again.
  private strokes: InkStroke[] = []
  private fingers = true
  private line: { id: number; type: string; points: number[]; pressure: number[] | null } | null = null
  private erasing: number | null = null
  private pan: { id: number; x: number; y: number } | null = null

  constructor(
    host: HTMLElement,
    private readonly events: SurfaceEvents
  ) {
    host.append(this.under, this.ink)
    this.ink.addEventListener('pointerdown', this.down)
    this.ink.addEventListener('pointermove', this.move)
    this.ink.addEventListener('pointerup', this.up)
    this.ink.addEventListener('pointercancel', this.up)
    this.ink.addEventListener('click', (e) => {
      if (this.state?.tool === 'note') this.events.onPoint(...this.at(e))
    })
  }

  update(next: SurfaceState) {
    // Leaving a tool mid-line drops the line.
    if (this.state?.tool !== next.tool) this.line = null
    this.state = next
    this.strokes = next.strokes
    this.fingers = next.fingerDraws
    const box = `0 0 ${next.size.w} ${next.size.h}`
    this.under.setAttribute('viewBox', box)
    this.ink.setAttribute('viewBox', box)
    const inking = next.tool === 'pen' || next.tool === 'marker' || next.tool === 'eraser'
    this.ink.setAttribute('class', `pdf-marks ink${inking || next.tool === 'note' ? ' active' : ''}${next.tool === 'eraser' ? ' eraser' : ''}`)
    this.ink.setAttribute('aria-label', next.label)
    this.ink.dataset.strokes = String(next.strokes.length)
    const rects = next.marks.flatMap((a) =>
      a.kind === 'highlight' ? (a.data?.rects ?? []).map((r) => el('rect', { x: r[0], y: r[1], width: r[2], height: r[3], fill: a.color ?? MARK_COLORS[0], opacity: HIGHLIGHT_OPACITY })) : []
    )
    const lines = (tool: InkStroke['tool']) =>
      next.strokes
        .filter((s) => s.tool === tool)
        .map((s) => {
          let path = this.drawn.get(s)
          if (!path) {
            path = el('path', {})
            dress(path, s)
            this.drawn.set(s, path)
          }
          return path
        })
    // The line being drawn lies with its own kind, so a marker line looks the same before and after the pen lifts.
    this.under.replaceChildren(...rects, ...lines('marker'), ...(next.tool === 'marker' ? [this.live] : []))
    this.ink.replaceChildren(...lines('pen'), ...(next.tool === 'marker' ? [] : [this.live]))
    this.show()
  }

  destroy() {
    this.under.remove()
    this.ink.remove()
  }

  private at(e: { clientX: number; clientY: number }): [number, number] {
    const r = this.ink.getBoundingClientRect()
    const scale = this.state?.scale ?? 1
    return [(e.clientX - r.left) / scale, (e.clientY - r.top) / scale]
  }

  private show() {
    const s = this.state
    if (!s || !this.line || (s.tool !== 'pen' && s.tool !== 'marker')) return this.live.setAttribute('d', '')
    const { points, pressure } = this.line
    dress(this.live, { color: s.color, width: s.width, tool: s.tool, points, ...(pressure ? { pressure } : {}) })
  }

  private erase(e: { clientX: number; clientY: number }) {
    const [x, y] = this.at(e)
    const next = this.strokes.filter((s) => !hitStroke(s, x, y, 6 / (this.state?.scale ?? 1)))
    if (next.length === this.strokes.length) return
    this.strokes = next
    this.events.onStrokes(next)
  }

  private down = (e: PointerEvent) => {
    const tool = this.state?.tool
    if ((tool !== 'pen' && tool !== 'marker' && tool !== 'eraser') || (e.pointerType === 'mouse' && e.button !== 0)) return
    if (e.pointerType === 'pen' && this.events.onStylus()) this.fingers = false
    if (e.pointerType === 'touch' && (!this.fingers || this.line?.type === 'pen')) {
      // A finger or the side of a hand while a stylus is in use: move the page, don't draw.
      this.pan = { id: e.pointerId, x: e.clientX, y: e.clientY }
      return
    }
    // A stylus takes over from a hand that touched down first.
    if (this.line && !(e.pointerType === 'pen' && this.line.type === 'touch')) return
    e.preventDefault()
    try {
      // Keeps the line going when the pen strays off the page.
      this.ink.setPointerCapture(e.pointerId)
    } catch {
      // The pointer has already gone; the line still ends on its own.
    }
    if (tool === 'eraser') {
      this.erasing = e.pointerId
      this.erase(e)
    } else {
      // Only a stylus says how hard it is pressed; a mouse and a finger report one fixed number.
      this.line = { id: e.pointerId, type: e.pointerType, points: this.at(e), pressure: e.pointerType === 'pen' && tool === 'pen' ? [e.pressure] : null }
      this.show()
    }
  }

  private move = (e: PointerEvent) => {
    if (this.pan?.id === e.pointerId) {
      this.events.scroller?.()?.scrollBy(this.pan.x - e.clientX, this.pan.y - e.clientY)
      this.pan = { id: e.pointerId, x: e.clientX, y: e.clientY }
    } else if (this.erasing === e.pointerId) this.erase(e)
    else if (this.line?.id === e.pointerId) {
      const { points, pressure } = this.line
      const scale = this.state?.scale ?? 1
      // The browser batches fast pen movement; the points in between keep quick writing smooth.
      const between = e.getCoalescedEvents?.() ?? []
      for (const one of between.length ? between : [e]) {
        const [x, y] = this.at(one)
        if (Math.hypot(x - points[points.length - 2], y - points[points.length - 1]) <= 0.3 / scale) continue
        points.push(x, y)
        pressure?.push(one.pressure)
      }
      this.show()
    }
  }

  private up = (e: PointerEvent) => {
    if (this.pan?.id === e.pointerId) this.pan = null
    if (this.erasing === e.pointerId) this.erasing = null
    const s = this.state
    if (!s || this.line?.id !== e.pointerId) return
    const done = finishStroke(this.line.points, this.line.pressure, 0.25 / Math.max(1, s.scale))
    this.line = null
    this.show()
    if (s.tool !== 'pen' && s.tool !== 'marker') return
    this.strokes = [...this.strokes, { color: s.color, width: s.width, tool: s.tool, ...done }]
    this.events.onStrokes(this.strokes)
  }
}
