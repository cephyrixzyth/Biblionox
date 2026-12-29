import { useCallback, useEffect, useRef, useState } from 'react'
import type { Box } from './comic'
import { panelsOf } from './comic-panels'

/**
 * Which panel of the open page is on screen. Until a page's panels are known, and for a page that
 * has none, there is no panel and the page is shown whole.
 */
export function usePanels(on: boolean, page: number, src: string | undefined, nextSrc: string | undefined, rtl: boolean) {
  // By picture and direction: a trimmed page is a different picture from the untrimmed one.
  const [found, setFound] = useState<Record<string, Box[]>>({})
  const looking = useRef(new Set<string>())
  /** The panel asked for on a page. Pages gone back to open at their last panel. */
  const [place, setPlace] = useState<{ page: number; at: number | 'last' }>({ page, at: 0 })
  const key = (url: string) => `${rtl ? 'rtl' : 'ltr'} ${url}`

  // The next page is looked at too, so turning to it goes straight to its first panel.
  useEffect(() => {
    if (!on) return
    for (const url of [src, nextSrc]) {
      if (!url || looking.current.has(key(url))) continue
      looking.current.add(key(url))
      void panelsOf(url, rtl).then((boxes) => setFound((f) => ({ ...f, [key(url)]: boxes })))
    }
  }, [on, src, nextSrc, rtl])

  const boxes = on && src ? (found[key(src)] ?? []) : []
  const wanted = place.page === page ? place.at : 0
  const at = wanted === 'last' ? boxes.length - 1 : Math.min(wanted, boxes.length - 1)

  /** Moves to the next or previous panel; false at the last (or first), when it is the page that turns. */
  const step = useCallback(
    (d: number): boolean => {
      if (at < 0 || !boxes[at + d]) return false
      setPlace({ page, at: at + d })
      return true
    },
    [at, boxes, page]
  )
  const enter = useCallback((to: number, d: number) => setPlace({ page: to, at: d < 0 ? 'last' : 0 }), [])

  return { panel: boxes[at] as Box | undefined, at, count: boxes.length, step, enter }
}
