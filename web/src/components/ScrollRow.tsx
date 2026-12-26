import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { t } from '../i18n'

/** A row of covers that scrolls sideways, with arrows at the ends when there is more that way. */
export function ScrollRow({ children }: { children: ReactNode }) {
  const row = useRef<HTMLUListElement>(null)
  const [more, setMore] = useState({ back: false, on: false })
  const measure = useCallback(() => {
    const el = row.current
    if (!el) return
    // Right-to-left pages count scrollLeft down from zero.
    const at = Math.abs(el.scrollLeft)
    const next = { back: at > 4, on: at + el.clientWidth < el.scrollWidth - 4 }
    setMore((m) => (m.back === next.back && m.on === next.on ? m : next))
  }, [])
  // Rows fill in after they first draw.
  useEffect(measure)
  useEffect(() => {
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [measure])

  const move = (way: 1 | -1) => {
    const el = row.current!
    const side = getComputedStyle(el).direction === 'rtl' ? -1 : 1
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    el.scrollBy({ left: way * side * el.clientWidth * 0.85, behavior: calm ? 'auto' : 'smooth' })
  }

  // The arrows are for the mouse: by keyboard, moving through the books already scrolls the row.
  return (
    <div className="scroll-row">
      <ul className="shelf" ref={row} onScroll={measure}>
        {children}
      </ul>
      {more.back && (
        <button type="button" className="row-arrow back" tabIndex={-1} aria-hidden="true" title={t('row.back')} onClick={() => move(-1)}>
          <ChevronLeft size={20} />
        </button>
      )}
      {more.on && (
        <button type="button" className="row-arrow on" tabIndex={-1} aria-hidden="true" title={t('row.on')} onClick={() => move(1)}>
          <ChevronRight size={20} />
        </button>
      )}
    </div>
  )
}
