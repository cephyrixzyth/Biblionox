import type { ComicNeighbours } from '@biblionox/api-client'
import { unzip } from 'fflate'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useApp } from '../context'
import { t } from '../i18n'
import { loadFile } from '../lib/offline'
import { progressSaver, useSaveOnLeave } from '../lib/progress'
import { href, navigate } from '../router'
import { contentBox, fractionOf, pageNames, spreadOf, spreads } from './comic'
import { useComicView } from './comic-view'
import { pageFromLocator } from './PdfReader'
import { toggleFullscreen, typing, useReaderKeys } from './keys'
import { ReaderChrome } from './ReaderChrome'
import type { ReaderProps } from './ReaderPage'
import './comic-reader.css'

function unzipAsync(data: Uint8Array): Promise<Record<string, Uint8Array>> {
  return new Promise((resolve, reject) =>
    unzip(data, { filter: (f) => pageNames([f.name]).length > 0 }, (err, out) => (err ? reject(err) : resolve(out)))
  )
}

const MIME: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp' }

/** Trims plain margins from a page image, returning a new object URL (or the original if nothing to trim). */
async function cropped(url: string): Promise<string> {
  const img = new Image()
  img.src = url
  await img.decode()
  const scale = Math.min(1, 400 / Math.max(img.naturalWidth, img.naturalHeight))
  const w = Math.max(1, Math.round(img.naturalWidth * scale))
  const h = Math.max(1, Math.round(img.naturalHeight * scale))
  const probe = document.createElement('canvas')
  probe.width = w
  probe.height = h
  const ctx = probe.getContext('2d', { willReadFrequently: true })
  if (!ctx) return url
  ctx.drawImage(img, 0, 0, w, h)
  const b = contentBox(ctx.getImageData(0, 0, w, h).data, w, h)
  if (b.width === w && b.height === h) return url
  const out = document.createElement('canvas')
  out.width = Math.round(b.width / scale)
  out.height = Math.round(b.height / scale)
  out.getContext('2d')!.drawImage(img, b.x / scale, b.y / scale, out.width, out.height, 0, 0, out.width, out.height)
  const blob = await new Promise<Blob | null>((r) => out.toBlob(r, 'image/jpeg', 0.92))
  return blob ? URL.createObjectURL(blob) : url
}

export default function ComicReader({ work, holding, file, start, list, end }: ReaderProps) {
  const { client } = useApp()
  const [empty, setEmpty] = useState(false)
  const [pages, setPages] = useState<string[]>([])
  const [wide, setWide] = useState<Set<number>>(new Set())
  const [page, setPage] = useState(0)
  const { info, settings, change, keepForSeries, reset } = useComicView(holding.id)
  const layout = settings?.layout ?? 'single'
  const rtl = settings?.rtl ?? false
  const crop = settings?.crop ?? false
  const [cropUrls, setCropUrls] = useState<Record<number, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [showSettings, setShowSettings] = useState(false)
  const strip = useRef<HTMLDivElement>(null)
  const [neighbours, setNeighbours] = useState<ComicNeighbours | null>(null)
  // At either end of the book, the first page turn says what is there; the second opens it.
  const [offer, setOffer] = useState<'next' | 'previous' | null>(null)
  // Opened at its last page by turning back: nothing is saved until a page is turned.
  const heldBack = useRef(!!end)
  const cropping = useRef(new Set<number>())
  const made = useRef<string[]>([])
  const saver = useMemo(() => progressSaver(client, holding.id), [client, holding.id])
  useSaveOnLeave(saver)

  useEffect(() => {
    let wanted = true
    client.comicNeighbours(holding.id, list).then(
      (n) => wanted && setNeighbours(n),
      () => undefined // Without the server there is no next issue to offer.
    )
    return () => {
      wanted = false
    }
  }, [client, holding.id, list])

  useEffect(() => {
    let cancelled = false
    let urls: string[] = []
    ;(async () => {
      const data = new Uint8Array(await (await loadFile(client, file)).arrayBuffer())
      const entries = await unzipAsync(data)
      if (cancelled) return
      urls = pageNames(Object.keys(entries)).map((name) => {
        const ext = name.split('.').pop()!.toLowerCase()
        return URL.createObjectURL(new Blob([entries[name] as BlobPart], { type: MIME[ext] ?? 'image/jpeg' }))
      })
      setPages(urls)
      setEmpty(urls.length === 0)
      const p = pageFromLocator(start.locator)
      setPage(Math.min(urls.length - 1, Math.max(0, p ? p - 1 : Math.round(start.fraction * (urls.length - 1)))))
    })().catch((e: Error) => !cancelled && setError(e.message))
    return () => {
      cancelled = true
      void saver.flush()
      urls.forEach((u) => URL.revokeObjectURL(u))
    }
  }, [file.id])

  const groups = useMemo(() => spreads(pages.length, layout, wide), [pages.length, layout, wide])
  const current = spreadOf(groups, page)

  // Nothing is shown, or saved, before it is known how this book is read.
  const ready = !!settings && pages.length > 0

  useEffect(() => {
    if (!ready || heldBack.current) return
    saver.update({ fraction: fractionOf(current, groups.length), locator: `page:${page + 1}`, finished: current === groups.length - 1 })
  }, [page, current, groups.length, ready, saver])

  // Trim borders of the pages on screen (and the next spread, so turning is instant).
  useEffect(() => {
    if (!crop || layout === 'webtoon') return
    // Each page is trimmed once: ones already being worked on are not started again.
    const wanted = [...(groups[current] ?? []), ...(groups[current + 1] ?? [])].filter((i) => !(i in cropUrls) && !cropping.current.has(i))
    for (const i of wanted) {
      cropping.current.add(i)
      const source = pages[i]
      void cropped(source)
        .catch(() => source) // A page that can't be decoded is shown as it is.
        .then((u) => {
          if (u !== source) made.current.push(u)
          setCropUrls((c) => ({ ...c, [i]: u }))
        })
    }
  }, [crop, layout, current, groups, pages, cropUrls])

  // The trimmed pictures are freed with the reader.
  useEffect(() => {
    const urls = made.current
    return () => urls.forEach((u) => URL.revokeObjectURL(u))
  }, [])

  const openIssue = useCallback(
    (way: 'next' | 'previous') => {
      const issue = neighbours?.[way]
      if (!issue) return
      void saver.flush()
      navigate(href.issue(issue.workId, issue.holdingId, { list: neighbours.list?.id, end: way === 'previous' }))
    },
    [neighbours, saver]
  )

  const go = useCallback(
    (d: number) => {
      if (!ready) return
      const way = d > 0 ? 'next' : 'previous'
      // Turning the other way puts the offer away without moving.
      if (offer && offer !== way) return setOffer(null)
      const to = groups[current + d]
      if (to) {
        heldBack.current = false
        setPage(to[0])
      } else if (offer === way) openIssue(way)
      else if (neighbours?.[way]) setOffer(way)
    },
    [ready, offer, groups, current, neighbours, openIssue]
  )

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return
      if (e.key === ']') openIssue('next')
      else if (e.key === '[') openIssue('previous')
      else if (e.key === 'Escape' && offer) setOffer(null)
      else return
      e.preventDefault()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [openIssue, offer])

  // "Next" is the arrow pointing the way pages turn: left for right-to-left books.
  const paged = layout !== 'webtoon'
  useReaderKeys({
    next: paged ? () => go(1) : undefined,
    prev: paged ? () => go(-1) : undefined,
    fullscreen: () => toggleFullscreen(),
    settings: () => setShowSettings((s) => !s)
  })
  useEffect(() => {
    if (!paged || !rtl) return
    // In right-to-left books the arrow keys follow the page direction.
    const flip = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      e.preventDefault()
      e.stopImmediatePropagation()
      go(e.key === 'ArrowLeft' ? 1 : -1)
    }
    window.addEventListener('keydown', flip, true)
    return () => window.removeEventListener('keydown', flip, true)
  }, [go, paged, rtl])

  function onImg(i: number, img: HTMLImageElement) {
    if (img.naturalWidth > img.naturalHeight * 1.1 && !wide.has(i)) setWide((w) => new Set(w).add(i))
  }

  function onScroll() {
    const el = strip.current
    if (!el) return
    const imgs = [...el.querySelectorAll('img')]
    const top = el.scrollTop + el.clientHeight / 3
    const idx = imgs.findIndex((im) => im.offsetTop + im.offsetHeight > top)
    if (idx >= 0 && idx !== page) setPage(idx)
  }

  // Jump the long strip to the saved page once, when it first renders.
  const scrolled = useRef(false)
  useEffect(() => {
    if (layout !== 'webtoon' || scrolled.current || !strip.current || !ready) return
    scrolled.current = true
    strip.current.querySelectorAll('img')[page]?.scrollIntoView()
  }, [layout, ready, page])

  const shown = groups[current] ?? []
  const ordered = rtl ? shown.slice().reverse() : shown
  const left = () => go(rtl ? 1 : -1)
  const right = () => go(rtl ? -1 : 1)

  return (
    <div className="reader comic">
      <ReaderChrome workId={work.id} title={work.title} status={ready ? t('reader.page', { page: String(page + 1), total: String(pages.length) }) : null}>
        <button onClick={() => setShowSettings((s) => !s)} aria-pressed={showSettings}>
          {t('reader.settings')}
        </button>
      </ReaderChrome>
      {error && <p className="error">{t('error.generic', { message: error })}</p>}
      {empty && !error && <p className="error">{t('reader.noPages')}</p>}
      <div className="reader-body">
        {!ready ? (
          !error && !empty && <p className="reader-msg" aria-busy="true">{t('reader.loading')}</p>
        ) : layout === 'webtoon' ? (
          <div className="strip" ref={strip} onScroll={onScroll}>
            {pages.map((u, i) => (
              <img key={i} src={u} alt={t('reader.page', { page: String(i + 1), total: String(pages.length) })} loading="lazy" />
            ))}
            {neighbours?.next && (
              <button className="primary comic-strip-next" onClick={() => openIssue('next')}>
                {t('reader.upNext', { title: neighbours.next.title })}
              </button>
            )}
          </div>
        ) : (
          <>
            <button className="page-turn prev" onClick={left} aria-label={rtl ? t('reader.next') : t('reader.prev')} />
            <div className={`spread n${ordered.length}`}>
              {ordered.map((i) => (
                <img
                  key={i}
                  src={(crop && cropUrls[i]) || pages[i]}
                  alt={t('reader.page', { page: String(i + 1), total: String(pages.length) })}
                  onLoad={(e) => onImg(i, e.currentTarget)}
                />
              ))}
            </div>
            <button className="page-turn next" onClick={right} aria-label={rtl ? t('reader.prev') : t('reader.next')} />
          </>
        )}
        {offer && neighbours?.[offer] && (
          <div className="comic-offer">
            <p role="status">
              <strong>{t(offer === 'next' ? 'reader.upNext' : 'reader.before', { title: neighbours[offer].title })}</strong>
              <span className="muted">{t('reader.turnAgain')}</span>
            </p>
            <button className="primary" onClick={() => openIssue(offer)}>
              {t('reader.openIssue')}
            </button>
            <button onClick={() => setOffer(null)}>{t('reader.furtherStay')}</button>
          </div>
        )}
        {showSettings && settings && (
          <aside className="reader-panel settings">
            <fieldset>
              <legend>{t('reader.layout')}</legend>
              {(
                [
                  ['single', 'reader.single'],
                  ['double', 'reader.double'],
                  ['shifted', 'reader.shifted'],
                  ['webtoon', 'reader.webtoon']
                ] as const
              ).map(([v, label]) => (
                <label key={v}>
                  <input type="radio" name="layout" checked={layout === v} onChange={() => change({ layout: v })} />
                  {t(label)}
                </label>
              ))}
            </fieldset>
            {(neighbours?.previous || neighbours?.next) && (
              <div className="comic-view-actions">
                <button disabled={!neighbours.previous} onClick={() => openIssue('previous')} aria-keyshortcuts="[">
                  {t('reader.prevIssue')}
                </button>
                <button disabled={!neighbours.next} onClick={() => openIssue('next')} aria-keyshortcuts="]">
                  {t('reader.nextIssue')}
                </button>
              </div>
            )}
            <label>
              <input type="checkbox" checked={rtl} onChange={(e) => change({ rtl: e.target.checked })} />
              {t('reader.rtl')}
            </label>
            <label>
              <input type="checkbox" checked={crop} onChange={(e) => change({ crop: e.target.checked })} />
              {t('reader.crop')}
            </label>
            <div className="comic-view-actions">
              {info?.series && (
                <button onClick={keepForSeries} aria-describedby="comic-series-hint">
                  {t('reader.forSeries')}
                </button>
              )}
              <button onClick={reset}>{t('reader.resetView')}</button>
              {info?.series && (
                <p id="comic-series-hint" className="muted" role="status">
                  {t(info.series.view && !info.book ? 'reader.usingSeries' : 'reader.forSeriesHint', { series: info.series.name })}
                </p>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  )
}
