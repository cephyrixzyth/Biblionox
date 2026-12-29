import { useEffect, useRef, useState } from 'react'
import { ev } from '../lib/eveningText'
import './evening.css'

export interface OpenPicture {
  src: string
  alt: string
}

/** Smaller than this both ways is an ornament between paragraphs, not a picture. */
const ORNAMENT = 64
const STEPS = [1, 1.5, 2, 3, 4, 6]

/** The picture a tap in a book landed on. One inside a link stays a link. */
export function pictureAt(target: EventTarget | null): OpenPicture | null {
  // From the book's own frame, whose elements are not this window's.
  const img = (target as Element | null)?.closest?.('img') as HTMLImageElement | null | undefined
  if (!img || img.closest('a[href]') || (img.naturalWidth < ORNAMENT && img.naturalHeight < ORNAMENT)) return null
  return { src: img.currentSrc || img.src, alt: img.alt }
}

/** A picture from the book, as large as the window, and larger. */
export function PictureZoom({ picture, onClose }: { picture: OpenPicture; onClose: () => void }) {
  const box = useRef<HTMLDialogElement>(null)
  const [step, setStep] = useState(0)
  useEffect(() => {
    const el = box.current!
    if (typeof el.showModal === 'function') el.showModal()
    else el.setAttribute('open', '')
  }, [])
  return (
    <dialog
      ref={box}
      className="picture-zoom"
      aria-label={picture.alt || ev('picture')}
      onKeyDown={(e) => {
        // Keys here move around the picture; they would turn the page as well.
        e.stopPropagation()
        if (e.key === '+' || e.key === '=') setStep((s) => Math.min(STEPS.length - 1, s + 1))
        if (e.key === '-') setStep((s) => Math.max(0, s - 1))
      }}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
    >
      <div className="picture-zoom-bar">
        <p>{picture.alt}</p>
        <button type="button" aria-label={ev('zoom.out')} disabled={step === 0} onClick={() => setStep(step - 1)}>
          −
        </button>
        <span role="status">{Math.round(STEPS[step] * 100)}%</span>
        <button type="button" aria-label={ev('zoom.in')} disabled={step === STEPS.length - 1} onClick={() => setStep(step + 1)}>
          +
        </button>
        <button type="button" onClick={onClose}>
          {ev('close')}
        </button>
      </div>
      <div className="picture-zoom-page" tabIndex={0} role="group" aria-label={picture.alt || ev('picture')}>
        <img src={picture.src} alt={picture.alt || ev('picture')} style={{ width: `${STEPS[step] * 100}%` }} />
      </div>
    </dialog>
  )
}
