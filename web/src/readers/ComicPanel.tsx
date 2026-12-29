import { useEffect, useRef, useState } from 'react'
import type { Box, Size } from './comic'
import { panelView } from './comic-panels'

/** One panel of a page, enlarged to fill the screen, with the rest of the page dimmed around it. */
export function ComicPanel({ src, panel, label }: { src: string; panel: Box; label: string }) {
  const box = useRef<HTMLDivElement>(null)
  const [area, setArea] = useState<Size>({ width: 0, height: 0 })
  const [natural, setNatural] = useState<{ src: string; size: Size } | null>(null)

  useEffect(() => {
    const el = box.current
    if (!el) return
    const measure = () => setArea({ width: el.clientWidth, height: el.clientHeight })
    measure()
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    watch?.observe(el)
    return () => watch?.disconnect()
  }, [])

  const view = natural?.src === src && area.width > 0 ? panelView(panel, natural.size, area) : null
  return (
    <div className="spread comic-panel" ref={box}>
      <span className="sr-only" role="status">
        {label}
      </span>
      {/* A new page is a new picture, so it doesn't slide in from the last one's place. */}
      <div key={src} className="comic-panel-page" style={view ? { width: view.width, height: view.height, transform: `translate(${view.x}px, ${view.y}px)` } : { visibility: 'hidden' }}>
        <img src={src} alt="" draggable={false} onLoad={(e) => setNatural({ src, size: { width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight } })} />
        <div className="comic-panel-light" style={{ left: `${panel.x * 100}%`, top: `${panel.y * 100}%`, width: `${panel.width * 100}%`, height: `${panel.height * 100}%` }} />
      </div>
    </div>
  )
}
