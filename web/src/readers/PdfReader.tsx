import { GlobalWorkerOptions, getDocument, type PDFDocumentLoadingTask, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useApp } from '../context'
import { t } from '../i18n'
import { loadFile } from '../lib/offline'
import { progressSaver, useSaveOnLeave } from '../lib/progress'
import { setReaderPrefs, useReaderPrefs } from '../lib/prefs'
import { toggleFullscreen, useReaderKeys } from './keys'
import { ReaderChrome } from './ReaderChrome'
import { ReadingRuler, type RulerHandle } from './ReadingRuler'
import type { ReaderProps } from './ReaderPage'
import { api } from '../tools/api'
import { pdfOcrPath } from './PdfOcrPanel'

GlobalWorkerOptions.workerSrc = workerUrl

/** "page:12" → 12 (1-based); anything else → null. */
export function pageFromLocator(locator: string | null): number | null {
  const m = /^page:(\d+)$/.exec(locator ?? '')
  return m ? Number(m[1]) : null
}

export default function PdfReader({ work, holding, file, start, find }: ReaderProps) {
  const { client } = useApp()
  const canvas = useRef<HTMLCanvasElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null)
  const [page, setPage] = useState(1)
  const [zoom, setZoom] = useState(1)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState(find?.words ?? '')
  const [hits, setHits] = useState<number[] | null>(null)
  const drawing = useRef<Promise<unknown>>(Promise.resolve())
  const searchRun = useRef(0)
  const saver = useMemo(() => progressSaver(client, holding.id), [client, holding.id])
  useSaveOnLeave(saver)

  useEffect(() => {
    let cancelled = false
    let task: PDFDocumentLoadingTask | null = null
    ;(async () => {
      const ocr = navigator.onLine === false ? null : await api<{ readUrl: string | null }>(pdfOcrPath(file.id)).catch(() => null)
      if (cancelled) return
      const book = ocr?.readUrl ? await loadFile(client, { ...file, url: ocr.readUrl }).catch(() => loadFile(client, file)) : await loadFile(client, file)
      const data = new Uint8Array(await book.arrayBuffer())
      if (cancelled) return
      task = getDocument({ data })
      const loaded = await task.promise
      if (cancelled) return
      setDoc(loaded)
      const p = pageFromLocator(find?.at ?? start.locator) ?? Math.max(1, Math.round(start.fraction * loaded.numPages))
      setPage(Math.min(loaded.numPages, p))
    })().catch((e: Error) => !cancelled && setError(e.message))
    return () => {
      cancelled = true
      void saver.flush()
      void task?.destroy()
    }
  }, [file.id])

  useEffect(() => {
    if (!doc || !canvas.current || !box.current) return
    let task: RenderTask | null = null
    let cancelled = false
    ;(async () => {
      const p = await doc.getPage(page)
      // One drawing on the canvas at a time: starting while the last one is still stopping fails and leaves the old page up.
      await drawing.current
      if (cancelled) return
      const base = p.getViewport({ scale: 1 })
      const fit = Math.min((box.current!.clientWidth - 16) / base.width, (box.current!.clientHeight - 16) / base.height)
      const scale = Math.max(0.2, fit) * zoom
      const dpr = window.devicePixelRatio || 1
      const vp = p.getViewport({ scale: scale * dpr })
      const c = canvas.current!
      c.width = vp.width
      c.height = vp.height
      c.style.width = `${vp.width / dpr}px`
      c.style.height = `${vp.height / dpr}px`
      task = p.render({ canvas: c, viewport: vp })
      drawing.current = task.promise.catch(() => undefined)
      await drawing.current
    })()
    saver.update({ fraction: doc.numPages ? page / doc.numPages : 0, locator: `page:${page}`, finished: page === doc.numPages })
    return () => {
      cancelled = true
      task?.cancel()
    }
  }, [doc, page, zoom, saver])

  const prefs = useReaderPrefs()
  const ruler = useRef<RulerHandle>(null)
  useReaderKeys({
    next: () => go(1),
    prev: () => go(-1),
    ruler: () => setReaderPrefs({ ruler: { ...prefs.ruler, on: !prefs.ruler.on } }),
    rulerUp: prefs.ruler.on ? () => ruler.current?.moveBy(-1) : undefined,
    rulerDown: prefs.ruler.on ? () => ruler.current?.moveBy(1) : undefined,
    fullscreen: () => toggleFullscreen(),
    search: () => document.querySelector<HTMLInputElement>('.reader-bar input[type=search]')?.focus()
  })

  function go(d: number) {
    if (doc) setPage((p) => Math.min(doc.numPages, Math.max(1, p + d)))
  }

  async function search() {
    if (!doc || !query.trim()) return
    const needle = query.toLowerCase()
    const found: number[] = []
    // A new search takes over from one still running.
    const run = ++searchRun.current
    setHits([])
    for (let i = 1; i <= doc.numPages; i++) {
      const text = await (await doc.getPage(i)).getTextContent()
      if (run !== searchRun.current) return
      if (text.items.some((it) => 'str' in it && it.str.toLowerCase().includes(needle))) {
        found.push(i)
        setHits([...found])
      }
    }
  }

  return (
    <div className="reader">
      <ReaderChrome workId={work.id} title={work.title} status={doc ? t('reader.page', { page: String(page), total: String(doc.numPages) }) : null}>
        <button onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))} aria-label={t('reader.zoomOut')}>
          −
        </button>
        <button onClick={() => setZoom((z) => Math.min(4, z + 0.25))} aria-label={t('reader.zoomIn')}>
          +
        </button>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault()
            void search().catch((err: Error) => setError(err.message))
          }}
        >
          <input type="search" aria-label={t('reader.search')} placeholder={t('reader.search')} value={query} onChange={(e) => setQuery(e.target.value)} />
        </form>
      </ReaderChrome>
      {error && <p className="error">{t('error.generic', { message: error })}</p>}
      <div className="reader-body">
        <button className="page-turn prev" onClick={() => go(-1)} aria-label={t('reader.prev')} />
        <div className="reader-stage">
          <div className="reader-host pdf" ref={box}>
            <canvas ref={canvas} />
          </div>
          {prefs.ruler.on && <ReadingRuler ref={ruler} lines={prefs.ruler.lines} dim={prefs.ruler.dim} />}
        </div>
        <button className="page-turn next" onClick={() => go(1)} aria-label={t('reader.next')} />
        {hits && (
          <aside className="reader-panel">
            {hits.length === 0 && <p className="muted">{t('reader.noResults')}</p>}
            <ul className="plain">
              {hits.map((h) => (
                <li key={h}>
                  <button className="link" onClick={() => setPage(h)}>
                    {t('reader.page', { page: String(h), total: String(doc?.numPages ?? 0) })}
                  </button>
                </li>
              ))}
            </ul>
          </aside>
        )}
      </div>
    </div>
  )
}
