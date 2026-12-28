import { useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react'
import './marks.css'

const SIZE = 200
const ZOOM = 2.5

/** A round lens over the picture under the pointer or finger. */
export function Magnifier({ on, children }: { on: boolean; children: ReactNode }) {
  const [lens, setLens] = useState<CSSProperties | null>(null)
  if (!on) return children

  const look = (e: PointerEvent) => {
    const img = e.target
    // A turned page is drawn sideways, which a background picture can't follow.
    if (!(img instanceof HTMLImageElement) || img.style.transform) return setLens(null)
    const r = img.getBoundingClientRect()
    const at = (point: number) => -(point * ZOOM - SIZE / 2)
    setLens({
      left: e.clientX - SIZE / 2,
      top: e.clientY - SIZE / 2,
      backgroundImage: `url("${img.currentSrc || img.src}")`,
      backgroundSize: `${r.width * ZOOM}px ${r.height * ZOOM}px`,
      backgroundPosition: `${at(e.clientX - r.left)}px ${at(e.clientY - r.top)}px`
    })
  }
  return (
    <div className="magnified" onPointerMove={look} onPointerDown={look} onPointerLeave={() => setLens(null)} onPointerCancel={() => setLens(null)}>
      {children}
      {lens && <div className="magnifier" aria-hidden="true" style={lens} />}
    </div>
  )
}
