import { useEffect, useRef, useState } from 'react'
import { t } from '../i18n'
import { rt } from '../lib/readingText'
import './page-grid.css'

interface Props {
  total: number
  /** The open page, counted from 0 like the rest. */
  page: number
  marked?: number[]
  /** Makes the small picture of a page: an address, or a blob address with `free` set. */
  picture: (page: number) => Promise<string>
  /** The addresses are blobs, to be let go of with the grid. */
  free?: boolean
  onOpen: (page: number) => void
}

function Small({ page, picture, free }: Pick<Props, 'picture' | 'free'> & { page: number }) {
  const [url, setUrl] = useState<string | null>(null)
  const place = useRef<HTMLSpanElement>(null)
  const make = useRef(picture)
  make.current = picture
  useEffect(() => {
    let live = true
    let made: string | null = null
    const letGo = (u: string | null) => u && free && URL.revokeObjectURL(u)
    const load = () =>
      void make.current(page).then(
        (u) => {
          if (!live) return void letGo(u)
          setUrl((made = u))
        },
        // The number under the empty frame still leads to the page.
        () => undefined
      )
    // A long book has hundreds; each is drawn as it comes into sight.
    const watch = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((seen) => seen.some((s) => s.isIntersecting) && (watch!.disconnect(), load()), { rootMargin: '200px' })
    if (watch && place.current) watch.observe(place.current)
    else load()
    return () => {
      live = false
      watch?.disconnect()
      letGo(made)
    }
  }, [page, free])
  return (
    <span ref={place} className="page-small">
      {url && <img src={url} alt="" />}
    </span>
  )
}

/** Every page small, side by side, to find one by what is on it. */
export function PageGrid({ total, page, marked = [], picture, free, onOpen }: Props) {
  const open = useRef<HTMLButtonElement>(null)
  // In braces: some browsers answer scrolling with a promise, which an effect must not return.
  useEffect(() => {
    open.current?.scrollIntoView?.({ block: 'center' })
  }, [])
  return (
    <ul className="page-grid">
      {Array.from({ length: total }, (_, i) => (
        <li key={i}>
          <button type="button" ref={i === page ? open : undefined} aria-current={i === page ? 'page' : undefined} onClick={() => onOpen(i)}>
            <Small page={i} picture={picture} free={free} />
            <span>
              <span className="sr">{t('reader.page', { page: String(i + 1), total: String(total) })}</span>
              <span aria-hidden="true">{i + 1}</span>
              {marked.includes(i) && (
                <>
                  <span aria-hidden="true"> ★</span>
                  <span className="sr"> {rt('pages.marked')}</span>
                </>
              )}
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}
