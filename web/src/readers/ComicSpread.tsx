import { useEffect, useRef, useState, type RefObject } from 'react'
import { t } from '../i18n'
import { clampZoom, pageSizes, type ComicFit, type Size } from './comic'

interface Props {
  /** The pages on screen, left to right, each with the picture to show. */
  pages: { index: number; src: string }[]
  total: number
  fit: ComicFit
  zoom: number
  onZoom: (zoom: number) => void
  /** Degrees each turned page is turned, by page number from 0. */
  rotate: Record<string, number>
  onImage: (index: number, image: HTMLImageElement) => void
  onError: () => void
  /** A click on the page, with where the page is in the window. */
  onTap?: (e: MouseEvent, page: DOMRect) => void
  /** The scrolling box, for reading a tall page a screen at a time. */
  box: RefObject<HTMLDivElement | null>
}

const span = (points: Map<number, { x: number; y: number }>) => {
  const [a, b] = [...points.values()]
  return Math.hypot(a.x - b.x, a.y - b.y)
}

/**
 * One page or a pair, fitted, zoomed and turned. Zoom with two fingers, or Ctrl and the wheel; what
 * no longer fits is scrolled.
 */
export function ComicSpread({ pages, total, fit, zoom, onZoom, rotate, onImage, onError, onTap, box }: Props) {
  const [area, setArea] = useState<Size>({ width: 0, height: 0 })
  const [natural, setNatural] = useState<Record<string, Size>>({})
  const now = useRef({ zoom, onZoom })
  now.current = { zoom, onZoom }

  useEffect(() => {
    const el = box.current
    if (!el) return
    const measure = () => setArea((a) => (a.width === el.clientWidth && a.height === el.clientHeight ? a : { width: el.clientWidth, height: el.clientHeight }))
    measure()
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    watch?.observe(el)

    // Ctrl and the wheel is also how a touchpad reports a pinch. The browser would zoom the whole app.
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return
      e.preventDefault()
      now.current.onZoom(clampZoom(now.current.zoom * Math.exp(-e.deltaY / 300)))
    }
    const fingers = new Map<number, { x: number; y: number }>()
    let from: { span: number; zoom: number } | null = null
    const down = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') return
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      from = fingers.size === 2 ? { span: span(fingers), zoom: now.current.zoom } : null
    }
    const move = (e: PointerEvent) => {
      if (!fingers.has(e.pointerId)) return
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (from && from.span > 0) now.current.onZoom(clampZoom((from.zoom * span(fingers)) / from.span))
    }
    const up = (e: PointerEvent) => {
      fingers.delete(e.pointerId)
      from = null
    }
    el.addEventListener('wheel', wheel, { passive: false })
    el.addEventListener('pointerdown', down)
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
    return () => {
      watch?.disconnect()
      el.removeEventListener('wheel', wheel)
      el.removeEventListener('pointerdown', down)
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
    }
  }, [box])

  // A page seen for the first time starts at its top.
  const first = pages.map((p) => p.index).join()
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollLeft = 0
  }, [box, first])

  const turned = (index: number) => rotate[String(index)] ?? 0
  const sideways = (index: number) => turned(index) % 180 !== 0
  // The plain fit is left to the stylesheet; anything else is worked out from the pictures' own sizes.
  const free = fit !== 'screen' || zoom !== 1 || pages.some((p) => turned(p.index))
  const known = free && area.width > 0 && pages.every((p) => natural[p.src])
  const sizes = known
    ? pageSizes(
        pages.map((p) => (sideways(p.index) ? { width: natural[p.src].height, height: natural[p.src].width } : natural[p.src])),
        fit,
        area,
        zoom
      )
    : null

  return (
    <div className={`spread n${pages.length}${free ? ' free' : ''}`} data-fit={fit} data-zoom={zoom.toFixed(2)} ref={box} onClick={(e) => onTap?.(e.nativeEvent, e.currentTarget.getBoundingClientRect())}>
      {pages.map((p, i) => {
        const size = sizes?.[i]
        const degrees = turned(p.index)
        const image = (
          <img
            key={p.index}
            src={p.src}
            alt={t('reader.page', { page: String(p.index + 1), total: String(total) })}
            draggable={false}
            onError={onError}
            style={{
              // The frame is the page as turned; the picture inside is laid out before turning.
              ...(size && (sideways(p.index) ? { width: size.height, height: size.width } : size)),
              ...(degrees ? { transform: size ? `translate(-50%, -50%) rotate(${degrees}deg)` : `rotate(${degrees}deg)` } : undefined)
            }}
            onLoad={(e) => {
              const img = e.currentTarget
              setNatural((n) => ({ ...n, [p.src]: { width: img.naturalWidth, height: img.naturalHeight } }))
              onImage(p.index, img)
            }}
          />
        )
        return degrees && size ? (
          <span key={p.index} className="comic-turned" style={size}>
            {image}
          </span>
        ) : (
          image
        )
      })}
    </div>
  )
}
