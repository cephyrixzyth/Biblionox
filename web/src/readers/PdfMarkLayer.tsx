import type { Annotation } from '@biblionox/api-client'
import { useEffect, useRef, useState } from 'react'
import { t, type StringKey } from '../i18n'
import { MarkSurface, type SurfaceEvents, type SurfaceState } from './pdf-mark-surface'
import { MARK_COLORS } from './pdf-marks'

export const COLOR_NAMES: StringKey[] = ['reader.color.yellow', 'reader.color.green', 'reader.color.blue', 'reader.color.pink', 'reader.color.red', 'reader.color.black']

interface LayerProps extends Omit<SurfaceState, 'label'> {
  onStrokes: SurfaceEvents['onStrokes']
  onStylus: SurfaceEvents['onStylus']
  onPoint: SurfaceEvents['onPoint']
  scroller: () => HTMLElement | null
}

/** The marks on the page and the drawing surface: see MarkSurface, which the phone reader shares. */
export function PdfMarkLayer({ onStrokes, onStylus, onPoint, scroller, ...state }: LayerProps) {
  const host = useRef<HTMLDivElement>(null)
  const surface = useRef<MarkSurface | null>(null)
  const events = useRef({ onStrokes, onStylus, onPoint, scroller })
  events.current = { onStrokes, onStylus, onPoint, scroller }
  useEffect(() => {
    const made = new MarkSurface(host.current!, {
      onStrokes: (next) => events.current.onStrokes(next),
      onStylus: () => events.current.onStylus(),
      onPoint: (x, y) => events.current.onPoint(x, y),
      scroller: () => events.current.scroller()
    })
    surface.current = made
    return () => made.destroy()
  }, [])
  const label = t('reader.drawingSurface')
  useEffect(() => {
    surface.current?.update({ ...state, label })
  }, [state.size.w, state.size.h, state.scale, state.tool, state.color, state.width, state.fingerDraws, state.marks, state.strokes, label])
  return <div className="pdf-mark-host" ref={host} />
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
