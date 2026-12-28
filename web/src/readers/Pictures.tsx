import type { View } from 'foliate-js/view.js'
import { useEffect, useRef, useState } from 'react'
import { rt } from '../lib/readingText'
import { pictureBlob, picturesOf, type Picture } from './pictureList'
import './pictures.css'

/** Smaller than this both ways is an ornament between paragraphs, not a picture. */
const ORNAMENT = 64

function Shown({ view, picture, onSmall }: { view: View; picture: Picture; onSmall?: () => void }) {
  const [url, setUrl] = useState<string | null>(null)
  const place = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    let live = true
    let made: string | null = null
    const load = () =>
      void pictureBlob(view, picture.href).then(
        (blob) => {
          if (live) setUrl((made = URL.createObjectURL(blob)))
        },
        () => live && onSmall?.()
      )
    // A book can hold hundreds; each is opened as it comes into sight.
    const watch = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((seen) => seen.some((s) => s.isIntersecting) && (watch!.disconnect(), load()), { rootMargin: '200px' })
    if (watch && place.current) watch.observe(place.current)
    else load()
    return () => {
      live = false
      watch?.disconnect()
      if (made) URL.revokeObjectURL(made)
    }
  }, [view, picture.href])
  return (
    <span ref={place} className="picture-place">
      {url && <img src={url} alt="" onLoad={(e) => e.currentTarget.naturalWidth > 0 && e.currentTarget.naturalWidth < ORNAMENT && e.currentTarget.naturalHeight < ORNAMENT && onSmall?.()} />}
    </span>
  )
}

/** Every picture in the book: maps, plates and drawings, with the way to the page each is on. */
export function Pictures({ view, onGone }: { view: View; /** Left for the picture's page. */ onGone: () => void }) {
  const [list, setList] = useState<Picture[]>([])
  const [small, setSmall] = useState<ReadonlySet<string>>(new Set())
  const [looking, setLooking] = useState(true)
  const [open, setOpen] = useState<Picture | null>(null)
  useEffect(() => {
    let live = true
    void (async () => {
      for await (const p of picturesOf(view)) {
        if (!live) return
        setList((l) => [...l, p])
      }
    })().finally(() => live && setLooking(false))
    return () => {
      live = false
    }
  }, [view])

  const shown = list.filter((p) => !small.has(p.href))
  const name = (p: Picture) => p.alt || rt('pics.picture', { n: shown.indexOf(p) + 1 })
  if (open)
    return (
      <div className="picture-open">
        <button type="button" onClick={() => setOpen(null)}>
          {rt('pics.all')}
        </button>
        <figure>
          <Shown key={open.href} view={view} picture={open} />
          <figcaption>{name(open)}</figcaption>
        </figure>
        <button type="button" className="primary" onClick={() => void view.goTo(open.cfi).then(onGone)}>
          {rt('pics.go')}
        </button>
      </div>
    )
  return (
    <>
      <p role="status" className="muted">
        {looking ? rt('pics.looking') : shown.length ? '' : rt('pics.none')}
      </p>
      <ul className="picture-grid">
        {shown.map((p) => (
          <li key={p.href}>
            <button type="button" aria-label={name(p)} onClick={() => setOpen(p)}>
              <Shown view={view} picture={p} onSmall={() => setSmall((s) => new Set(s).add(p.href))} />
            </button>
          </li>
        ))}
      </ul>
    </>
  )
}
