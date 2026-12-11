import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { t } from '../i18n'

export interface RulerHandle {
  /** Moves the band to a point on screen (from the page or a chapter's frame). */
  moveTo(clientY: number): void
  moveBy(lines: number): void
}

const LINE = 30

/**
 * A band across the text with the rest dimmed, to keep the eye on a line or two. It follows the
 * pointer and moves with the ruler keys; clicks pass through to the book.
 */
export function ReadingRuler({ lines, dim, ref }: { lines: number; dim: number; ref: Ref<RulerHandle> }) {
  const box = useRef<HTMLDivElement>(null)
  const [top, setTop] = useState(120)
  const height = Math.max(1, lines) * LINE

  useImperativeHandle(ref, () => ({
    moveTo(clientY) {
      const r = box.current?.getBoundingClientRect()
      if (r) setTop(Math.min(r.height - height, Math.max(0, clientY - r.top - height / 2)))
    },
    moveBy(n) {
      const h = box.current?.clientHeight ?? 0
      setTop((y) => Math.min(Math.max(0, h - height), Math.max(0, y + n * LINE)))
    }
  }))

  useEffect(() => {
    const el = box.current?.parentElement
    if (!el) return
    const onMove = (e: PointerEvent) => {
      const r = box.current!.getBoundingClientRect()
      setTop(Math.min(r.height - height, Math.max(0, e.clientY - r.top - height / 2)))
    }
    el.addEventListener('pointermove', onMove)
    return () => el.removeEventListener('pointermove', onMove)
  }, [height])

  const shade = `rgba(0, 0, 0, ${dim})`
  return (
    <div className="ruler" ref={box} role="presentation" aria-label={t('ruler.label')}>
      <div className="ruler-shade" style={{ top: 0, height: top, background: shade }} />
      <div className="ruler-band" style={{ top, height }} />
      <div className="ruler-shade" style={{ top: top + height, bottom: 0, background: shade }} />
    </div>
  )
}
