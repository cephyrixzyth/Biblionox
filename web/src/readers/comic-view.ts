import type { ComicView, ComicViewInfo } from '@biblionox/api-client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useApp } from '../context'

/**
 * How this comic is shown. The server keeps each person's choice for the book and for its series,
 * so it follows them between devices; a copy stays in this browser for reading without a network.
 */

export type ViewSettings = Required<ComicView>

/** What this device last used, for books nobody has said anything about. */
const DEVICE_KEY = 'biblionox.comic'
const cacheKey = (holdingId: string) => `biblionox.comicView.${holdingId}`

function read<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null
  } catch {
    return null
  }
}

/** The book's choice, else its series', else the book's own nature, else this device's habit. */
export function resolveView(info: ComicViewInfo, device: ComicView | null): ViewSettings {
  return {
    layout: device?.layout ?? 'single',
    crop: device?.crop ?? false,
    panels: device?.panels ?? false,
    rtl: info.defaults.rtl,
    fit: 'screen',
    rotate: {},
    // A phone has no width to spare.
    width: window.innerWidth < 700 ? 100 : 70,
    ...info.series?.view,
    ...info.book
  }
}

const NOTHING: ComicViewInfo = { book: null, series: null, defaults: { rtl: false } }

export function useComicView(holdingId: string) {
  const { client } = useApp()
  const [info, setInfo] = useState<ComicViewInfo | null>(() => read<ComicViewInfo>(cacheKey(holdingId)))
  const current = useRef(info)
  // Once something is changed here, a late answer from the server is out of date.
  const touched = useRef(false)
  // Saves go one after another, so an earlier one can't land on top of a later one.
  const queue = useRef<Promise<unknown>>(Promise.resolve())

  const apply = useCallback(
    (next: ComicViewInfo) => {
      current.current = next
      setInfo(next)
      localStorage.setItem(cacheKey(holdingId), JSON.stringify(next))
    },
    [holdingId]
  )

  useEffect(() => {
    let wanted = true
    client.comicView(holdingId).then(
      (server) => wanted && !touched.current && apply(server),
      // No network, or an older server: what this browser remembers, or the plain defaults.
      () => wanted && !current.current && apply(NOTHING)
    )
    return () => {
      wanted = false
    }
  }, [client, holdingId, apply])

  const send = useCallback((save: () => Promise<unknown>) => {
    // A guest, or no network: the choice still holds in this browser.
    queue.current = queue.current.then(save).catch(() => undefined)
  }, [])

  const settings = info ? resolveView(info, read<ComicView>(DEVICE_KEY)) : null

  const change = useCallback(
    (patch: ComicView) => {
      const now = current.current
      if (!now) return
      touched.current = true
      apply({ ...now, book: { ...now.book, ...patch } })
      // A long strip suits one book, not the next one opened, so it is not carried over.
      const { layout, crop, panels } = patch
      if (layout !== 'webtoon' && (layout !== undefined || crop !== undefined || panels !== undefined)) {
        localStorage.setItem(DEVICE_KEY, JSON.stringify({ ...read<ComicView>(DEVICE_KEY), ...(layout && { layout }), ...(crop !== undefined && { crop }), ...(panels !== undefined && { panels }) }))
      }
      send(() => client.saveComicView(holdingId, 'book', patch))
    },
    [apply, client, holdingId, send]
  )

  const keepForSeries = useCallback(() => {
    const now = current.current
    if (!now?.series) return
    touched.current = true
    // What is on screen, but a width nobody chose stays with each screen's own default.
    const { layout, rtl, crop, panels } = resolveView(now, read<ComicView>(DEVICE_KEY))
    const view = { layout, rtl, crop, panels, ...now.series.view, ...now.book }
    const turned = now.book?.rotate
    apply({ ...now, book: turned ? { rotate: turned } : null, series: { ...now.series, view } })
    send(() => client.saveComicView(holdingId, 'series', view))
  }, [apply, client, holdingId, send])

  const reset = useCallback(() => {
    const now = current.current
    if (!now) return
    touched.current = true
    apply({ ...now, book: null, series: now.series && { ...now.series, view: null } })
    send(() => client.resetComicView(holdingId))
  }, [apply, client, holdingId, send])

  return { info, settings, change, keepForSeries, reset }
}
