import type { Annotation, InkStroke } from '@biblionox/api-client'
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { t, type StringKey } from '../i18n'
import { HIGHLIGHT_OPACITY, MARKER_OPACITY, MARK_COLORS, hitStroke, simplify, strokePath, type MarkTool } from './pdf-marks'

export const COLOR_NAMES: StringKey[] = ['reader.color.yellow', 'reader.color.green', 'reader.color.blue', 'reader.color.pink', 'reader.color.red', 'reader.color.black']

function Strokes({ strokes, tool }: { strokes: InkStroke[]; tool: InkStroke['tool'] }) {
  return (
    <>
      {strokes.map((s, i) =>
        s.tool === tool ? (
          <path key={i} d={strokePath(s.points)} stroke={s.color} strokeWidth={s.width} opacity={tool === 'marker' ? MARKER_OPACITY : 1} fill="none" strokeLinecap="round" strokeLinejoin="round" />
        ) : null
      )}
    </>
  )
}

interface LayerProps {
  /** Page size in PDF points, and screen pixels per point. */
  size: { w: number; h: number }
  scale: number
  tool: MarkTool
  color: string
  width: number
  /** Off once a stylus is in use, so a resting hand scrolls instead of scribbling. */
  fingerDraws: boolean
  marks: Annotation[]
  strokes: InkStroke[]
  onStrokes: (next: InkStroke[]) => void
  /** A stylus touched the page. Answers true when that turns finger drawing off. */
  onStylus: () => boolean
  /** The note tool was tapped here. */
  onPoint: (x: number, y: number) => void
  scroller: () => HTMLElement | null
}

/**
 * What has been marked on the page, and the surface the pen, marker and eraser work on.
 * Highlights and marker lines sit in one drawing that darkens the page like real ink on paper;
 * pen lines sit in another on top.
 */
export function PdfMarkLayer({ size, scale, tool, color, width, fingerDraws, marks, strokes, onStrokes, onStylus, onPoint, scroller }: LayerProps) {
  const svg = useRef<SVGSVGElement>(null)
  const live = useRef<SVGPathElement>(null)
  const line = useRef<{ id: number; type: string; points: number[] } | null>(null)
  const erasing = useRef<number | null>(null)
  const pan = useRef<{ id: number; x: number; y: number } | null>(null)
  // Kept current between redraws: two lines can end before the page is drawn again.
  const latest = useRef(strokes)
  latest.current = strokes
  const fingers = useRef(fingerDraws)
  fingers.current = fingerDraws
  const inking = tool === 'pen' || tool === 'marker' || tool === 'eraser'
  const box = `0 0 ${size.w} ${size.h}`

  const at = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = svg.current!.getBoundingClientRect()
    return [(e.clientX - r.left) / scale, (e.clientY - r.top) / scale]
  }
  const show = () => live.current?.setAttribute('d', line.current ? strokePath(line.current.points) : '')
  const erase = (e: { clientX: number; clientY: number }) => {
    const [x, y] = at(e)
    const next = latest.current.filter((s) => !hitStroke(s, x, y, 6 / scale))
    if (next.length !== latest.current.length) {
      latest.current = next
      onStrokes(next)
    }
  }

  function down(e: ReactPointerEvent<SVGSVGElement>) {
    if (!inking || (e.pointerType === 'mouse' && e.button !== 0)) return
    if (e.pointerType === 'pen' && onStylus()) fingers.current = false
    if (e.pointerType === 'touch' && (!fingers.current || line.current?.type === 'pen')) {
      // A finger or the side of a hand while a stylus is in use: move the page, don't draw.
      pan.current = { id: e.pointerId, x: e.clientX, y: e.clientY }
      return
    }
    // A stylus takes over from a hand that touched down first.
    if (line.current && !(e.pointerType === 'pen' && line.current.type === 'touch')) return
    e.preventDefault()
    try {
      // Keeps the line going when the pen strays off the page.
      svg.current?.setPointerCapture(e.pointerId)
    } catch {
      // The pointer has already gone; the line still ends on its own.
    }
    if (tool === 'eraser') {
      erasing.current = e.pointerId
      erase(e)
    } else {
      line.current = { id: e.pointerId, type: e.pointerType, points: at(e) }
      show()
    }
  }

  function move(e: ReactPointerEvent<SVGSVGElement>) {
    if (pan.current?.id === e.pointerId) {
      scroller()?.scrollBy(pan.current.x - e.clientX, pan.current.y - e.clientY)
      pan.current = { id: e.pointerId, x: e.clientX, y: e.clientY }
    } else if (erasing.current === e.pointerId) erase(e)
    else if (line.current?.id === e.pointerId) {
      const points = line.current.points
      // The browser batches fast pen movement; the points in between keep quick writing smooth.
      const between = e.nativeEvent.getCoalescedEvents?.() ?? []
      for (const one of between.length ? between : [e.nativeEvent]) {
        const [x, y] = at(one)
        if (Math.hypot(x - points[points.length - 2], y - points[points.length - 1]) > 0.3 / scale) points.push(x, y)
      }
      show()
    }
  }

  function up(e: ReactPointerEvent<SVGSVGElement>) {
    if (pan.current?.id === e.pointerId) pan.current = null
    if (erasing.current === e.pointerId) erasing.current = null
    if (line.current?.id !== e.pointerId) return
    const points = simplify(line.current.points, 0.25 / Math.max(1, scale))
    line.current = null
    show()
    if (tool !== 'pen' && tool !== 'marker') return
    latest.current = [...latest.current, { color, width, tool, points }]
    onStrokes(latest.current)
  }

  // Leaving the tool mid-line drops the line.
  useEffect(() => {
    line.current = null
    show()
  }, [tool])

  return (
    <>
      <svg className="pdf-marks under" viewBox={box} aria-hidden="true">
        {marks.map((a) =>
          a.kind === 'highlight'
            ? (a.data?.rects ?? []).map((r, i) => <rect key={`${a.id}-${i}`} x={r[0]} y={r[1]} width={r[2]} height={r[3]} fill={a.color ?? MARK_COLORS[0]} opacity={HIGHLIGHT_OPACITY} />)
            : null
        )}
        <Strokes strokes={strokes} tool="marker" />
        {tool === 'marker' && <path ref={live} stroke={color} strokeWidth={width} opacity={MARKER_OPACITY} fill="none" strokeLinecap="round" strokeLinejoin="round" />}
      </svg>
      <svg
        ref={svg}
        className={`pdf-marks ink${inking || tool === 'note' ? ' active' : ''}${tool === 'eraser' ? ' eraser' : ''}`}
        viewBox={box}
        role="img"
        aria-label={t('reader.drawingSurface')}
        data-strokes={strokes.length}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onClick={(e) => tool === 'note' && onPoint(...at(e))}
      >
        <Strokes strokes={strokes} tool="pen" />
        {tool !== 'marker' && <path ref={live} stroke={color} strokeWidth={width} fill="none" strokeLinecap="round" strokeLinejoin="round" />}
      </svg>
    </>
  )
}

export function ColorPicker({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  return (
    <span className="mark-colors" role="group" aria-label={t('reader.color')}>
      {MARK_COLORS.map((c, i) => (
        <button key={c} type="button" className="mark-color" style={{ background: c }} aria-label={t(COLOR_NAMES[i])} aria-pressed={value === c} onClick={() => onChange(c)} />
      ))}
    </span>
  )
}

interface EditorProps {
  /** The mark being changed, or none while a new note is being written. */
  mark: Annotation | null
  style: { left: number; top: number }
  onSave: (note: string) => void
  onColor: (color: string) => void
  onDelete: () => void
  onClose: () => void
}

/** The small box for writing a note on a pin or a highlight, recolouring a highlight, or deleting either. */
export function MarkEditor({ mark, style, onSave, onColor, onDelete, onClose }: EditorProps) {
  const [note, setNote] = useState(mark?.note ?? '')
  return (
    <form
      className="mark-editor"
      style={style}
      role="dialog"
      aria-label={t(mark?.kind === 'highlight' ? 'reader.highlightNote' : 'reader.pinnedNote')}
      onSubmit={(e) => {
        e.preventDefault()
        onSave(note.trim())
      }}
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
    >
      {mark?.text && <blockquote>{mark.text}</blockquote>}
      <textarea autoFocus rows={3} aria-label={t('reader.notePrompt')} placeholder={t('reader.notePrompt')} value={note} onChange={(e) => setNote(e.target.value)} />
      {mark?.kind === 'highlight' && <ColorPicker value={mark.color ?? MARK_COLORS[0]} onChange={onColor} />}
      <div className="row">
        <button className="primary" type="submit">
          {t('reader.save')}
        </button>
        {mark && (
          <button type="button" onClick={onDelete}>
            {t('reader.delete')}
          </button>
        )}
        <button type="button" onClick={onClose}>
          {t('reader.close')}
        </button>
      </div>
    </form>
  )
}
