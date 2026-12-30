import type { BiblionoxClient, ComicNeighbours, FileInfo } from '@biblionox/api-client'
import { unzip } from 'fflate'
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useApp } from '../context'
import { t } from '../i18n'
import { isSaved, loadFile } from '../lib/offline'
import { readerPrefs, setReaderPrefs, useReaderPrefs } from '../lib/prefs'
import { progressSaver, useSaveOnLeave } from '../lib/progress'
import { useTimeLeft } from '../lib/timeLeft'
import { href, navigate } from '../router'
import { clampZoom, contentBox, fractionOf, nearEnd, pageNames, spreadOf, spreads } from './comic'
import { useComicView } from './comic-view'
import { BookmarkPanel, useBookmarks } from './ComicBookmarks'
import { rt } from '../lib/readingText'
import { ComicScrubber } from './ComicScrubber'
import { PageGrid } from './PageGrid'
import { ReleaseSlider } from './ReleaseSlider'
import { ComicPanel } from './ComicPanel'
import { ComicSpread } from './ComicSpread'
import { ComicWords, useComicWords } from './ComicWords'
import { cw } from '../lib/comicWordsText'
import { usePanels } from './usePanels'
import { pageFromLocator } from './PdfReader'
import { toggleFullscreen, typing, useReaderKeys } from './keys'
import { tapPage } from './taps'
import { usePageFilter } from './ComfortMenu'
import { Magnifier } from './Magnifier'
import { ev } from '../lib/eveningText'
import { mk } from '../lib/marksText'
import { ReaderChrome } from './ReaderChrome'
import type { ReaderProps } from './ReaderPage'
import './comic-reader.css'

function unzipAsync(data: Uint8Array): Promise<Record<string, Uint8Array>> {
  return new Promise((resolve, reject) =>
    unzip(data, { filter: (f) => pageNames([f.name]).length > 0 }, (err, out) => (err ? reject(err) : resolve(out)))
  )
}

const MIME: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp' }

/** The whole file, unpacked in the browser. */
async function unpacked(client: BiblionoxClient, file: FileInfo): Promise<string[]> {
  const data = new Uint8Array(await (await loadFile(client, file)).arrayBuffer())
  const entries = await unzipAsync(data)
  return pageNames(Object.keys(entries)).map((name) => {
    const ext = name.split('.').pop()!.toLowerCase()
    return URL.createObjectURL(new Blob([entries[name] as BlobPart], { type: MIME[ext] ?? 'image/jpeg' }))
  })
}

/** Above this a comic is read a page at a time instead of being downloaded first. */
const STREAM_OVER = 25 * 1024 * 1024
/** How many pages past the screen are fetched before they are asked for. */
const AHEAD = 4

/**
 * The server's page addresses for a large comic, or null when the whole file should be used: it is
 * small, saved for offline reading, or the server can't take it apart. A converted archive has no
 * size until it is made, and counts as large.
 */
async function streamed(client: BiblionoxClient, file: FileInfo): Promise<string[] | null> {
  if (file.size !== null && file.size <= STREAM_OVER) return null
  if (await isSaved([file]).catch(() => false)) return null
  try {
    const { count } = await client.comicPages(file.id)
    return count > 0 ? Array.from({ length: count }, (_, i) => client.comicPageUrl(file.id, i)) : null
  } catch {
    return null
  }
}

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
  const { client, user } = useApp()
  const [empty, setEmpty] = useState(false)
  const [pages, setPages] = useState<string[]>([])
  const [wide, setWide] = useState<Set<number>>(new Set())
  const [page, setPage] = useState(0)
  const timeLeft = useTimeLeft(work.id, holding.id, pages.length ? (page + 1) / pages.length : undefined)
  const { info, settings, change, keepForSeries, reset } = useComicView(holding.id)
  // Panels are read one page at a time, whatever layout the book otherwise has.
  const byPanel = !!settings?.panels && settings.layout !== 'webtoon'
  const layout = byPanel ? 'single' : (settings?.layout ?? 'single')
  const rtl = settings?.rtl ?? false
  const crop = settings?.crop ?? false
  const prefs = useReaderPrefs()
  const fit = settings?.fit ?? 'screen'
  const rotate = settings?.rotate ?? {}
  // Zoom lasts while the book is open; how pages are fitted is remembered.
  const [zoom, setZoom] = useState(1)
  const spreadBox = useRef<HTMLDivElement>(null)
  // The strip's width while its slider is moving.
  const [widening, setWidening] = useState<number | null>(null)
  const stripWidth = widening ?? settings?.width ?? 70
  const [cropUrls, setCropUrls] = useState<Record<number, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [showSettings, setShowSettings] = useState(false)
  const [magnify, setMagnify] = useState(false)
  const strip = useRef<HTMLDivElement>(null)
  const [neighbours, setNeighbours] = useState<ComicNeighbours | null>(null)
  // At either end of the book, the first page turn says what is there; the second opens it.
  const [offer, setOffer] = useState<'next' | 'previous' | null>(null)
  // Opened at its last page by turning back: nothing is saved until a page is turned.
  const heldBack = useRef(!!end)
  const cropping = useRef(new Set<number>())
  const made = useRef<string[]>([])
  const [showMarks, setShowMarks] = useState(false)
  const [showPages, setShowPages] = useState(false)
  const [showWords, setShowWords] = useState(false)
  const canTranslate = useComicWords()
  const marks = useBookmarks(work.id, holding.id)
  // Where a jump left from, and where it landed: offered as the way back until a few pages are read on.
  const [back, setBack] = useState<{ from: number; landed: number } | null>(null)
  // Set while pages come one at a time from the server; holds what to do if one won't load.
  const whole = useRef<(() => void) | null>(null)
  const ahead = useRef(new Set<string>())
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
    const show = (found: string[]) => {
      urls = found
      setPages(found)
      setEmpty(found.length === 0)
    }
    ;(async () => {
      const remote = await streamed(client, file)
      const found = remote ?? (await unpacked(client, file))
      if (cancelled) return found.forEach((u) => URL.revokeObjectURL(u))
      show(found)
      if (remote)
        whole.current = () => {
          whole.current = null
          // If the whole file can't be had either, the pages that did load stay.
          unpacked(client, file).then(
            (all) => (cancelled ? all.forEach((u) => URL.revokeObjectURL(u)) : show(all)),
            () => undefined
          )
        }
      const p = pageFromLocator(start.locator)
      setPage(Math.min(found.length - 1, Math.max(0, p ? p - 1 : Math.round(start.fraction * (found.length - 1)))))
    })().catch((e: Error) => !cancelled && setError(e.message))
    return () => {
      cancelled = true
      whole.current = null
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

  // Fetch the next pages before they are turned to, and the one just behind.
  useEffect(() => {
    if (!whole.current) return
    const shown = layout === 'webtoon' ? [page] : (groups[current] ?? [])
    if (!shown.length) return
    const last = shown[shown.length - 1]
    for (let i = shown[0] - 1; i <= last + AHEAD; i++) {
      const url = pages[i]
      if (!url || shown.includes(i) || ahead.current.has(url)) continue
      ahead.current.add(url)
      new Image().src = url
    }
  }, [pages, page, current, groups, layout])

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
      navigate(href.issue(issue.workId, issue.holdingId, { list: neighbours.list?.id, end: way === 'previous', on: way === 'next' }))
    },
    [neighbours, saver]
  )

  /** Forgets the way back once a few pages have been read where the jump landed. */
  const readOn = useCallback((to: number) => setBack((b) => (b && Math.abs(to - b.landed) >= 3 ? null : b)), [])

  const shownSrc = (i: number) => (crop && cropUrls[i]) || pages[i]
  const guide = usePanels(byPanel && ready, page, shownSrc(page), shownSrc(page + 1), rtl)

  const go = useCallback(
    (d: number) => {
      if (!ready) return
      const way = d > 0 ? 'next' : 'previous'
      // Turning the other way puts the offer away without moving.
      if (offer && offer !== way) return setOffer(null)
      const to = groups[current + d]
      if (to) {
        heldBack.current = false
        guide.enter(to[0], d)
        setPage(to[0])
        readOn(to[0])
      } else if (offer === way) openIssue(way)
      else if (neighbours?.[way]) setOffer(way)
    },
    [ready, offer, groups, current, neighbours, openIssue, guide.enter]
  )

  const jumpTo = useCallback(
    (to: number) => {
      const target = Math.min(pages.length - 1, Math.max(0, to))
      if (target === page) return
      setOffer(null)
      heldBack.current = false
      if (Math.abs(target - page) >= 3) setBack({ from: page, landed: target })
      setPage(target)
      strip.current?.querySelectorAll('img')[target]?.scrollIntoView()
    },
    [page, pages.length]
  )

  const goBack = () => {
    if (!back) return
    jumpTo(back.from)
    setBack(null)
  }

  const toggleMark = useCallback(() => {
    if (ready) marks.toggle(layout === 'webtoon' ? [page] : (groups[current] ?? [page]))
  }, [ready, marks.toggle, layout, page, groups, current])

  /** Turns the page, after first going through its panels, or moving down (or up) a page too tall for the screen. */
  const turn = useCallback(
    (d: number) => {
      if (guide.step(d)) return setOffer(null)
      const el = spreadBox.current
      if (el && (d > 0 ? el.scrollTop + el.clientHeight < el.scrollHeight - 2 : el.scrollTop > 0)) el.scrollBy({ top: d * el.clientHeight * 0.9 })
      else go(d)
    },
    [go, guide.step]
  )

  /** Turns the page on screen (the first of a pair) a quarter further round. */
  const rotatePage = useCallback(() => {
    if (!ready || layout === 'webtoon') return
    const at = String(groups[current]?.[0] ?? page)
    const { [at]: was = 0, ...others } = rotate
    const by = (was + 90) % 360
    change({ rotate: by ? { ...others, [at]: by } : others })
  }, [ready, layout, groups, current, page, rotate, change])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return
      if (e.key === ']') openIssue('next')
      else if (e.key === '[') openIssue('previous')
      else if (e.key === 'Escape' && offer) setOffer(null)
      else if (e.key === 'b' && !e.repeat) toggleMark()
      else if (e.key === 'Home') jumpTo(0)
      else if (e.key === 'End') jumpTo(pages.length - 1)
      else if (layout === 'webtoon') return
      else if (e.key === '+' || e.key === '=') setZoom((z) => clampZoom(z * 1.25))
      else if (e.key === '-') setZoom((z) => clampZoom(z / 1.25))
      else if (e.key === '0') setZoom(1)
      else if (e.key === 'r' && !e.repeat) rotatePage()
      else if (e.key === 'p' && !e.repeat) change({ panels: !byPanel })
      else return
      e.preventDefault()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [openIssue, offer, toggleMark, jumpTo, pages.length, layout, rotatePage, change, byPanel])

  /** Moves the long strip by most of a screen; at either end it turns to the issues around. */
  const scrollStrip = useCallback(
    (d: number) => {
      const el = strip.current
      if (!el) return
      const atEnd = d > 0 ? el.scrollTop + el.clientHeight >= el.scrollHeight - 2 : el.scrollTop <= 0
      const way = d > 0 ? 'next' : 'previous'
      if (offer && offer !== way) setOffer(null)
      if (!atEnd) el.scrollBy({ top: d * el.clientHeight * 0.85, behavior: matchMedia?.('(prefers-reduced-motion: reduce)').matches || prefs.eink ? 'auto' : 'smooth' })
      else if (offer === way) openIssue(way)
      else if (neighbours?.[way]) setOffer(way)
    },
    [offer, neighbours, openIssue, prefs.eink]
  )

  // Closing the book within a few pages of the end counts it as read.
  const leaving = useRef<() => void>(() => undefined)
  leaving.current = () => {
    const last = layout === 'webtoon' ? page : Math.max(...(groups[current] ?? [0]))
    // Not for a page only jumped to, or turned back into, and not twice.
    if (!ready || back || heldBack.current || current === groups.length - 1) return
    if (!readerPrefs().comicNearEnd || !nearEnd(last, pages.length)) return
    saver.update({ fraction: fractionOf(current, groups.length), locator: `page:${page + 1}`, finished: true })
    void saver.flush()
  }
  useEffect(() => {
    const close = () => leaving.current()
    window.addEventListener('pagehide', close)
    return () => {
      window.removeEventListener('pagehide', close)
      close()
    }
  }, [])

  // "Next" is the arrow pointing the way pages turn: left for right-to-left books.
  const paged = layout !== 'webtoon'
  const pageFilter = usePageFilter()
  useReaderKeys({
    next: paged ? () => turn(1) : () => scrollStrip(1),
    prev: paged ? () => turn(-1) : () => scrollStrip(-1),
    fullscreen: () => toggleFullscreen(),
    settings: () => {
      setShowSettings((s) => !s)
      setShowWords(false)
    }
  })
  useEffect(() => {
    if (!paged || !rtl) return
    // In right-to-left books the arrow keys follow the page direction.
    const flip = (e: KeyboardEvent) => {
      // The page bar and note fields keep their own arrows.
      if (typing(e.target) || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
      e.preventDefault()
      e.stopImmediatePropagation()
      turn(e.key === 'ArrowLeft' ? 1 : -1)
    }
    window.addEventListener('keydown', flip, true)
    return () => window.removeEventListener('keydown', flip, true)
  }, [turn, paged, rtl])

  function onImg(i: number, img: HTMLImageElement) {
    if (img.naturalWidth > img.naturalHeight * 1.1 && !wide.has(i)) setWide((w) => new Set(w).add(i))
  }

  function onScroll() {
    const el = strip.current
    if (!el) return
    const imgs = [...el.querySelectorAll('img')]
    const top = el.scrollTop + el.clientHeight / 3
    // At the very bottom it is the last page, however short.
    const idx = el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 2 ? imgs.length - 1 : imgs.findIndex((im) => im.offsetTop + im.offsetHeight > top)
    if (idx >= 0 && idx !== page) {
      setPage(idx)
      readOn(idx)
    }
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
  const left = () => turn(rtl ? 1 : -1)
  const right = () => turn(rtl ? -1 : 1)

  return (
    <div className="reader comic" style={{ '--page-filter': pageFilter ?? 'none' } as CSSProperties}>
      <ReaderChrome workId={work.id} title={work.title} onTurn={(to) => (paged ? turn : scrollStrip)(to === 'next' ? 1 : -1)} place={page} pictures status={ready ? [t('reader.page', { page: String(page + 1), total: String(pages.length) }), timeLeft].filter(Boolean).join(' · ') : null}>
        <button
          onClick={() => {
            setShowPages((s) => !s)
            setShowWords(false)
            setShowMarks(false)
            setShowSettings(false)
          }}
          aria-pressed={showPages}
        >
          {rt('pages.title')}
        </button>
        <button
          onClick={() => {
            setShowMarks((s) => !s)
            setShowSettings(false)
            setShowPages(false)
            setShowWords(false)
          }}
          aria-pressed={showMarks}
        >
          {t('reader.bookmarks')}
        </button>
        {canTranslate && (
          <button
            onClick={() => {
              setShowWords((s) => !s)
              setShowMarks(false)
              setShowSettings(false)
              setShowPages(false)
            }}
            aria-pressed={showWords}
          >
            {cw('title')}
          </button>
        )}
        {paged && (
          <button onClick={() => setMagnify(!magnify)} aria-pressed={magnify}>
            {mk('magnifier')}
          </button>
        )}
        <button
          onClick={() => {
            setShowSettings((s) => !s)
            setShowMarks(false)
            setShowPages(false)
            setShowWords(false)
          }}
          aria-pressed={showSettings}
        >
          {t('reader.settings')}
        </button>
      </ReaderChrome>
      {error && <p className="error">{t('error.generic', { message: error })}</p>}
      {empty && !error && <p className="error">{t('reader.noPages')}</p>}
      <div className="reader-body">
        {!ready ? (
          !error && !empty && <p className="reader-msg" aria-busy="true">{t('reader.loading')}</p>
        ) : layout === 'webtoon' ? (
          <>
          <button className="page-turn prev" onClick={() => scrollStrip(-1)} aria-label={t('reader.scrollUp')} />
          <div className="strip" ref={strip} onScroll={onScroll} style={{ '--strip-width': `${stripWidth}%` } as CSSProperties}>
            {pages.map((u, i) => (
              <img key={i} src={u} alt={t('reader.page', { page: String(i + 1), total: String(pages.length) })} loading="lazy" onLoad={(e) => (e.currentTarget.dataset.loaded = '')} onError={() => whole.current?.()} />
            ))}
            {neighbours?.next && (
              <button className="primary comic-strip-next" onClick={() => openIssue('next')}>
                {t('reader.upNext', { title: neighbours.next.title })}
              </button>
            )}
          </div>
          <button className="page-turn next" onClick={() => scrollStrip(1)} aria-label={t('reader.scrollDown')} />
          </>
        ) : (
          <>
            <button className="page-turn prev" onClick={left} aria-label={rtl ? t('reader.next') : t('reader.prev')} />
            {guide.panel && !rotate[String(page)] ? (
              <ComicPanel
                src={shownSrc(page)}
                panel={guide.panel}
                label={t('reader.panelOf', { panel: String(guide.at + 1), panels: String(guide.count), page: String(page + 1), total: String(pages.length) })}
              />
            ) : (
              <Magnifier on={magnify}>
                <ComicSpread
                  box={spreadBox}
                  pages={ordered.map((i) => ({ index: i, src: shownSrc(i) }))}
                  total={pages.length}
                  fit={fit}
                  zoom={zoom}
                  onZoom={setZoom}
                  onTap={(e, page) => !magnify && zoom === 1 && tapPage(e, e.clientX, e.clientY, page, rtl, (to) => turn(to === 'next' ? 1 : -1))}
                  rotate={rotate}
                  onImage={onImg}
                  onError={() => whole.current?.()}
                />
              </Magnifier>
            )}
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
        {back && back.from !== page && (
          <button className="jump-back" onClick={goBack}>
            {t('reader.backTo', { page: String(back.from + 1) })}
          </button>
        )}
        {showMarks && (
          <BookmarkPanel
            bookmarks={marks.bookmarks}
            shown={layout === 'webtoon' ? [page] : (groups[current] ?? [])}
            error={marks.error}
            onToggle={toggleMark}
            onNote={marks.setNote}
            onOpen={jumpTo}
          />
        )}
        {showPages && ready && (
          <aside className="reader-panel" aria-label={rt('pages.title')}>
            <h2>{rt('pages.title')}</h2>
            <PageGrid total={pages.length} page={page} marked={marks.bookmarks.map((b) => b.page)} picture={async (i) => pages[i]} onOpen={jumpTo} />
          </aside>
        )}
        {showWords && ready && <ComicWords fileId={file.id} pages={layout === 'webtoon' ? [page] : shown} rtl={rtl} />}
        {showSettings && settings && (
          <aside className="reader-panel settings" aria-label={t('reader.settings')}>
            <h2>{t('reader.settings')}</h2>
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
                  <input type="radio" name="layout" checked={settings.layout === v} onChange={() => change({ layout: v })} />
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
            {layout === 'webtoon' && (
              <label className="comic-range">
                {t('reader.stripWidth', { percent: String(stripWidth) })}
                <ReleaseSlider
                  min={15}
                  max={100}
                  step={5}
                  value={stripWidth}
                  onMove={setWidening}
                  onRelease={(width) => {
                    setWidening(null)
                    change({ width })
                  }}
                />
              </label>
            )}
            {layout !== 'webtoon' && (
              <>
                <fieldset>
                  <legend>{t('reader.fit')}</legend>
                  {(
                    [
                      ['screen', 'reader.fitScreen'],
                      ['width', 'reader.fitWidth'],
                      ['height', 'reader.fitHeight'],
                      ['original', 'reader.fitOriginal']
                    ] as const
                  ).map(([v, label]) => (
                    <label key={v}>
                      <input
                        type="radio"
                        name="fit"
                        checked={fit === v}
                        onChange={() => {
                          setZoom(1)
                          change({ fit: v })
                        }}
                      />
                      {t(label)}
                    </label>
                  ))}
                </fieldset>
                <div className="comic-view-actions">
                  <button onClick={() => setZoom(clampZoom(zoom / 1.25))} aria-keyshortcuts="-">
                    {t('reader.zoomOut')}
                  </button>
                  <button onClick={() => setZoom(1)} aria-keyshortcuts="0" disabled={zoom === 1}>
                    {t('reader.zoomReset', { percent: String(Math.round(zoom * 100)) })}
                  </button>
                  <button onClick={() => setZoom(clampZoom(zoom * 1.25))} aria-keyshortcuts="+">
                    {t('reader.zoomIn')}
                  </button>
                  <button onClick={rotatePage} aria-keyshortcuts="r">
                    {t('reader.rotate')}
                  </button>
                  {pages[page] && user.canDownload !== false && (
                    <a className="button" href={pages[page]} download={`${work.title} ${page + 1}`}>
                      {ev('page.save')}
                    </a>
                  )}
                </div>
              </>
            )}
            <label>
              <input type="checkbox" checked={rtl} onChange={(e) => change({ rtl: e.target.checked })} />
              {t('reader.rtl')}
            </label>
            {settings.layout !== 'webtoon' && (
              <label>
                <input type="checkbox" checked={byPanel} aria-keyshortcuts="p" aria-describedby="comic-panels-hint" onChange={(e) => change({ panels: e.target.checked })} />
                {t('reader.panels')}
              </label>
            )}
            {byPanel && (
              <p id="comic-panels-hint" className="muted">
                {t('reader.panelsHint')}
              </p>
            )}
            <label>
              <input type="checkbox" checked={crop} onChange={(e) => change({ crop: e.target.checked })} />
              {t('reader.crop')}
            </label>
            <label>
              <input type="checkbox" checked={prefs.comicNearEnd} onChange={(e) => setReaderPrefs({ comicNearEnd: e.target.checked })} />
              {t('reader.nearEnd')}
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
      {ready && pages.length > 1 && <ComicScrubber page={page} total={pages.length} rtl={rtl} marked={marks.bookmarks.map((b) => b.page)} onJump={jumpTo} />}
    </div>
  )
}
