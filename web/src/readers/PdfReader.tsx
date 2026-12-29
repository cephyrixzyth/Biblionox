import type { Annotation, InkStroke } from '@biblionox/api-client'
import { GlobalWorkerOptions, TextLayer, getDocument, type PDFDocumentLoadingTask, type PDFDocumentProxy, type PDFPageProxy, type RenderTask } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { useApp } from '../context'
import { t, type StringKey } from '../i18n'
import { AnnotationStore } from '../lib/annotations'
import { rt } from '../lib/readingText'
import { loadFile } from '../lib/offline'
import { progressSaver, useSaveOnLeave } from '../lib/progress'
import { useTimeLeft } from '../lib/timeLeft'
import { setReaderPrefs, useReaderPrefs } from '../lib/prefs'
import { useSetlist } from './setlist'
import { href, navigate } from '../router'
import { toggleFullscreen, useReaderKeys } from './keys'
import { usePageFilter } from './ComfortMenu'
import { ReaderChrome } from './ReaderChrome'
import { ReadingRuler, type RulerHandle } from './ReadingRuler'
import type { ReaderProps } from './ReaderPage'
import { api, download } from '../tools/api'
import { pdfOcrPath } from './PdfOcrPanel'
import { GuidePanel } from './GuidePanel'
import { readingFeatures } from './LookupPanel'
import { ColorPicker } from './ColorPicker'
import { contentBox, type Box } from './comic'
import { PageGrid } from './PageGrid'
import { PdfFlow } from './PdfFlow'
import { MarkEditor, PdfMarkLayer } from './PdfMarkLayer'
import { MARKER_WIDTHS, MARK_COLORS, PEN_WIDTHS, hitRects, inkKey, marksOnPage, mergeRects, pageFromLocator, strokesOf, type MarkTool, type Rect } from './pdf-marks'

GlobalWorkerOptions.workerSrc = workerUrl

export { pageFromLocator }

const TOOLS: MarkTool[] = ['highlight', 'note', 'pen', 'marker', 'eraser']
const SIZES = ['reader.size.thin', 'reader.size.medium', 'reader.size.thick'] as const
/** A drawing that hasn't reached the server yet carries an id that starts like this. */
const UNSAVED = 'unsaved-ink-'

async function drawSmall(page: PDFPageProxy, width: number): Promise<HTMLCanvasElement> {
  const canvas = document.createElement('canvas')
  const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width })
  canvas.width = viewport.width
  canvas.height = viewport.height
  await page.render({ canvas, viewport }).promise
  return canvas
}

/** The part of a page inside its plain margins, with a little air left around it, in the page's own measure. */
async function insideMargins(page: PDFPageProxy): Promise<Box> {
  const { width, height } = page.getViewport({ scale: 1 })
  const small = await drawSmall(page, 300)
  const ctx = small.getContext('2d')
  if (!ctx) return { x: 0, y: 0, width, height }
  const b = contentBox(ctx.getImageData(0, 0, small.width, small.height).data, small.width, small.height)
  const by = width / small.width
  const air = width * 0.015
  const x = Math.max(0, b.x * by - air)
  const y = Math.max(0, b.y * by - air)
  return { x, y, width: Math.min(width, (b.x + b.width) * by + air) - x, height: Math.min(height, (b.y + b.height) * by + air) - y }
}

/** Kept with the browser: a phone wants its PDFs as text more often than a large screen does. */
const FLOW_KEY = 'bnx-pdf-flow'
const flowKept = () => {
  try {
    return localStorage.getItem(FLOW_KEY) === '1'
  } catch {
    return false
  }
}

/** A page drawn small, as a blob address. */
async function smallPage(doc: PDFDocumentProxy, n: number): Promise<string> {
  const canvas = await drawSmall(await doc.getPage(n), 200)
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', 0.8))
  if (!blob) throw new Error('no picture')
  return URL.createObjectURL(blob)
}

export default function PdfReader({ work, holding, file, start, find, mark, setlist }: ReaderProps) {
  const { client } = useApp()
  const canvas = useRef<HTMLCanvasElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null)
  const [page, setPage] = useState(1)
  const timeLeft = useTimeLeft(work.id, holding.id, doc ? page / doc.numPages : undefined)
  const list = useSetlist(setlist, work.id)
  const [zoom, setZoom] = useState(1)
  const [flow, setFlow] = useState(flowKept)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState(find?.words ?? '')
  const [hits, setHits] = useState<number[] | null>(null)
  const drawing = useRef<Promise<unknown>>(Promise.resolve())
  const searchRun = useRef(0)
  const prefs = useReaderPrefs()
  const { pdfTrim } = prefs
  const saver = useMemo(() => progressSaver(client, holding.id), [client, holding.id])
  useSaveOnLeave(saver)

  // Highlights, pinned notes and drawings.
  const store = useMemo(() => new AnnotationStore(client, work.id), [client, work.id])
  const pageBox = useRef<HTMLDivElement>(null)
  const textDiv = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<{ page: number; w: number; h: number; scale: number; trim: Box | null } | null>(null)
  const [marks, setMarks] = useState<Annotation[]>([])
  const marksRef = useRef(marks)
  marksRef.current = marks
  const [marksLoaded, setMarksLoaded] = useState(false)
  const [markup, setMarkup] = useState(false)
  const [tool, setTool] = useState<MarkTool>('none')
  const [colors, setColors] = useState<Record<'highlight' | 'pen' | 'marker', string>>({ highlight: MARK_COLORS[0], pen: MARK_COLORS[5], marker: MARK_COLORS[0] })
  const [sizeIx, setSizeIx] = useState(1)
  const [fingerDraws, setFingerDraws] = useState(true)
  const stylusSeen = useRef(false)
  const [ink, setInk] = useState<InkStroke[]>([])
  const inkRef = useRef(ink)
  inkRef.current = ink
  const [history, setHistory] = useState<{ undo: InkStroke[][]; redo: InkStroke[][] }>({ undo: [], redo: [] })
  const [panel, setPanel] = useState<null | 'search' | 'notes' | 'guide' | 'pages'>(null)
  const [hasGuide, setHasGuide] = useState(false)
  useEffect(() => {
    void readingFeatures(client).then((f) => setHasGuide(!!f?.guide))
  }, [client])
  const [edit, setEdit] = useState<null | { id: string } | { at: [number, number] }>(null)
  const dirty = useRef(new Set<number>())
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const saving = useRef<Promise<unknown>>(Promise.resolve())
  const colorTool = tool === 'pen' || tool === 'marker' ? tool : 'highlight'
  const pageMarks = useMemo(() => marksOnPage(marks, holding.id, page), [marks, holding.id, page])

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
    if (!doc || flow || !canvas.current || !box.current) return
    let task: RenderTask | null = null
    let text: TextLayer | null = null
    let cancelled = false
    ;(async () => {
      const p = await doc.getPage(page)
      // One drawing on the canvas at a time: starting while the last one is still stopping fails and leaves the old page up.
      await drawing.current
      if (cancelled) return
      const base = p.getViewport({ scale: 1 })
      const trim = pdfTrim ? await insideMargins(p) : null
      if (cancelled || !box.current) return
      const seen = trim ?? base
      const fit = Math.min((box.current.clientWidth - 16) / seen.width, (box.current.clientHeight - 16) / seen.height)
      const scale = Math.max(0.2, fit) * zoom
      const dpr = window.devicePixelRatio || 1
      const vp = p.getViewport({ scale: scale * dpr })
      const c = canvas.current!
      c.width = vp.width
      c.height = vp.height
      c.style.width = `${vp.width / dpr}px`
      c.style.height = `${vp.height / dpr}px`
      setView({ page, w: base.width, h: base.height, scale, trim })
      task = p.render({ canvas: c, viewport: vp })
      drawing.current = task.promise.catch(() => undefined)
      await drawing.current
      if (cancelled || !textDiv.current) return
      // The page's words as invisible, selectable text over the picture of the page, for highlighting.
      textDiv.current.replaceChildren()
      text = new TextLayer({ textContentSource: p.streamTextContent(), container: textDiv.current, viewport: p.getViewport({ scale }) })
      await text.render().catch(() => undefined)
    })()
    return () => {
      cancelled = true
      task?.cancel()
      text?.cancel()
    }
  }, [doc, page, zoom, flow, pdfTrim])

  useEffect(() => {
    if (doc) saver.update({ fraction: doc.numPages ? page / doc.numPages : 0, locator: `page:${page}`, finished: page === doc.numPages })
  }, [doc, page, saver])

  useEffect(() => {
    let current = true
    store.list().then(
      (list) => {
        if (!current) return
        setMarks(list)
        setMarksLoaded(true)
      },
      (e: Error) => current && setError(e.message)
    )
    return () => {
      current = false
    }
  }, [store])

  // Each page starts with its own drawing and a fresh undo list.
  useEffect(() => {
    setInk(strokesOf(marksOnPage(marksRef.current, holding.id, page)))
    setHistory({ undo: [], redo: [] })
    setEdit(null)
  }, [page, marksLoaded, holding.id])

  // Opened from the list of highlights: once the page is up, the highlight or note opens too.
  const markShown = useRef(false)
  useEffect(() => {
    if (!mark?.id || markShown.current || !doc || !marksLoaded) return
    const wanted = marksRef.current.find((a) => a.id === mark.id)
    if (wanted && pageFromLocator(wanted.locator) !== page) return
    markShown.current = true
    if (wanted && wanted.kind !== 'drawing' && wanted.data) setEdit({ id: wanted.id })
  }, [mark?.id, doc, marksLoaded, page])

  /** Saves a copy of the PDF with the highlights, notes and handwriting written into it. */
  const [copying, setCopying] = useState(false)
  async function downloadCopy() {
    setCopying(true)
    try {
      // Lines still on their way to the server belong in the copy.
      await flushInk()
      await download(`/files/${file.id}/with-notes`, t('reader.copyName', { name: file.name.replace(/\.pdf$/i, '') }))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setCopying(false)
    }
  }

  /** Sends one page's drawing to the server: the whole page under one key, or nothing if it was wiped clean. */
  const saveInk = useCallback(
    async (p: number) => {
      const drawings = marksOnPage(marksRef.current, holding.id, p).filter((a) => a.kind === 'drawing' && a.holdingId === holding.id)
      const mine = drawings[0]
      if (!mine) return
      const strokes = mine.data?.strokes ?? []
      if (strokes.length) {
        const saved = await store.add({ holdingId: holding.id, locator: `page:${p}`, kind: 'drawing', externalKey: inkKey(holding.id, p), data: mine.data })
        // Lines drawn while this was on its way stay; only the id is taken from the answer.
        setMarks((list) => list.map((a) => (a.id === mine.id ? { ...a, id: saved.id } : a)))
      } else {
        if (!mine.id.startsWith(UNSAVED)) await store.remove(mine.id)
        setMarks((list) => list.filter((a) => a.id !== mine.id || (a.data?.strokes?.length ?? 0) > 0))
      }
    },
    [store, holding.id]
  )

  const flushInk = useCallback(() => {
    clearTimeout(saveTimer.current)
    for (const p of dirty.current) {
      saving.current = saving.current.then(() => saveInk(p)).catch((e: Error) => setError(t('reader.marksNotSaved', { message: e.message })))
    }
    dirty.current.clear()
    return saving.current
  }, [saveInk])

  // Drawings are saved shortly after the pen lifts, and at once on turning the page or leaving.
  useEffect(() => {
    const leave = () => void flushInk()
    window.addEventListener('pagehide', leave)
    return () => {
      window.removeEventListener('pagehide', leave)
      leave()
    }
  }, [flushInk])
  useEffect(() => () => void flushInk(), [page, flushInk])

  function putInk(next: InkStroke[]) {
    inkRef.current = next
    setInk(next)
    const size: [number, number] | undefined = view ? [view.w, view.h] : undefined
    setMarks((list) => {
      const drawings = marksOnPage(list, holding.id, page).filter((a) => a.kind === 'drawing')
      const now = new Date().toISOString()
      const kept: Annotation = drawings.find((a) => a.holdingId === holding.id) ?? {
        id: UNSAVED + page,
        workId: work.id,
        holdingId: holding.id,
        locator: `page:${page}`,
        kind: 'drawing',
        text: null,
        note: null,
        color: null,
        createdAt: now,
        updatedAt: now
      }
      // Other drawings shown on this page (an import, or a second device's) fold into this one.
      const extra = drawings.filter((a) => a.id !== kept.id)
      for (const a of extra) if (!a.id.startsWith(UNSAVED)) void store.remove(a.id).catch(() => undefined)
      const one = { ...kept, data: { ...kept.data, ...(size ? { size } : {}), strokes: next }, updatedAt: now }
      return [...list.filter((a) => a.id !== kept.id && !extra.includes(a)), one]
    })
    dirty.current.add(page)
    clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => void flushInk(), 700)
  }

  function changeInk(next: InkStroke[]) {
    const before = inkRef.current
    setHistory((h) => ({ undo: [...h.undo.slice(-99), before], redo: [] }))
    putInk(next)
  }

  function stepInk(from: 'undo' | 'redo') {
    const to = from === 'undo' ? 'redo' : 'undo'
    const back = history[from][history[from].length - 1]
    if (!back) return
    setHistory({ ...history, [from]: history[from].slice(0, -1), [to]: [...history[to], ink] })
    putInk(back)
  }

  const fail = (e: Error) => setError(t('reader.marksNotSaved', { message: e.message }))

  /** Highlights the words selected on the page. */
  function highlightSelection() {
    const sel = window.getSelection()
    if (!view || !sel || sel.isCollapsed || !sel.rangeCount || !textDiv.current?.contains(sel.anchorNode)) return
    const origin = pageBox.current!.getBoundingClientRect()
    const rects = mergeRects(
      [...sel.getRangeAt(0).getClientRects()].map((r): Rect => [(r.left - origin.left) / view.scale, (r.top - origin.top) / view.scale, r.width / view.scale, r.height / view.scale])
    )
    const text = sel.toString().replace(/\s+/g, ' ').trim().slice(0, 2000)
    sel.removeAllRanges()
    if (!rects.length) return
    store
      .add({ holdingId: holding.id, locator: `page:${page}`, kind: 'highlight', text, color: colors.highlight, data: { size: [view.w, view.h], rects } })
      .then((a) => setMarks((list) => [...list, { ...a, data: a.data ?? { rects } }]), fail)
  }

  function saveNote(note: string) {
    if (!edit || !view) return
    if ('id' in edit) {
      const id = edit.id
      store.update(id, { note }).then(() => setMarks((list) => list.map((a) => (a.id === id ? { ...a, note } : a))), fail)
    } else if (note) {
      const data = { size: [view.w, view.h] as [number, number], at: edit.at }
      store.add({ holdingId: holding.id, locator: `page:${page}`, kind: 'note', note, data }).then((a) => setMarks((list) => [...list, { ...a, data: a.data ?? data }]), fail)
    }
    setEdit(null)
  }

  function removeMark(a: Annotation) {
    setEdit(null)
    if (a.kind === 'drawing' && pageFromLocator(a.locator) === page) return changeInk([])
    setMarks((list) => list.filter((x) => x.id !== a.id))
    if (!a.id.startsWith(UNSAVED)) store.remove(a.id).catch(fail)
  }

  function recolor(a: Annotation, color: string) {
    setColors((c) => ({ ...c, highlight: color }))
    setMarks((list) => list.map((x) => (x.id === a.id ? { ...x, color } : x)))
    store.update(a.id, { color }).catch(fail)
  }

  /** A click on the page opens the highlight under it. */
  function pick(e: ReactMouseEvent) {
    if (!view || (tool !== 'none' && tool !== 'highlight') || !window.getSelection()?.isCollapsed) return
    if ((e.target as HTMLElement).closest('.mark-editor, .pdf-pin')) return
    const origin = pageBox.current!.getBoundingClientRect()
    const x = (e.clientX - origin.left) / view.scale
    const y = (e.clientY - origin.top) / view.scale
    const hit = pageMarks.find((a) => a.kind === 'highlight' && hitRects((a.data?.rects ?? []) as Rect[], x, y))
    setEdit(hit ? { id: hit.id } : null)
  }

  function chooseTool(next: MarkTool) {
    setTool((now) => (now === next ? 'none' : next))
    setEdit(null)
    // Choosing Highlight with words already selected highlights them.
    if (next === 'highlight') highlightSelection()
  }

  const pageFilter = usePageFilter()
  const ruler = useRef<RulerHandle>(null)
  useReaderKeys({
    next: () => go(1),
    prev: () => go(-1),
    ruler: () => setReaderPrefs({ ruler: { ...prefs.ruler, on: !prefs.ruler.on } }),
    rulerUp: prefs.ruler.on ? () => ruler.current?.moveBy(-1) : undefined,
    rulerDown: prefs.ruler.on ? () => ruler.current?.moveBy(1) : undefined,
    fullscreen: () => toggleFullscreen(),
    highlight: () => highlightSelection(),
    back: () => (edit ? setEdit(null) : tool !== 'none' ? setTool('none') : undefined),
    search: () => document.querySelector<HTMLInputElement>('.reader-bar input[type=search]')?.focus()
  })

  /** The page a jump left, until a few pages have been read from where it landed. */
  const [back, setBack] = useState<{ from: number; landed: number } | null>(null)
  function jumpTo(to: number) {
    if (to !== page) setBack({ from: back?.from ?? page, landed: to })
    setPage(to)
  }
  useEffect(() => setBack((b) => (b && (page === b.from || Math.abs(page - b.landed) >= 3) ? null : b)), [page])

  function go(d: number) {
    if (!doc) return
    // Past either end of a piece, a setlist goes on to its neighbour.
    if (d > 0 && page >= doc.numPages && list.next) return navigate(href.setlist(list.next, setlist!))
    if (d < 0 && page <= 1 && list.prev) return navigate(href.setlist(list.prev, setlist!, true))
    setPage((p) => Math.min(doc.numPages, Math.max(1, p + d)))
  }

  async function search() {
    if (!doc || !query.trim()) return
    const needle = query.toLowerCase()
    const found: number[] = []
    // A new search takes over from one still running.
    const run = ++searchRun.current
    setHits([])
    setPanel('search')
    for (let i = 1; i <= doc.numPages; i++) {
      const text = await (await doc.getPage(i)).getTextContent()
      if (run !== searchRun.current) return
      if (text.items.some((it) => 'str' in it && it.str.toLowerCase().includes(needle))) {
        found.push(i)
        setHits([...found])
      }
    }
  }

  const editing = edit && 'id' in edit ? (marks.find((a) => a.id === edit.id) ?? null) : null
  const editAt: [number, number] | null = !edit ? null : 'at' in edit ? edit.at : editing?.kind === 'highlight' ? [editing.data?.rects?.[0]?.[0] ?? 0, (editing.data?.rects?.at(-1)?.[1] ?? 0) + (editing.data?.rects?.at(-1)?.[3] ?? 0)] : (editing?.data?.at ?? null)
  const shown = view && view.page === page ? view : null
  const listed = marks
    .filter((a) => !a.holdingId || a.holdingId === holding.id)
    .map((a) => ({ a, page: pageFromLocator(a.locator) }))
    .sort((x, y) => (x.page ?? 0) - (y.page ?? 0) || x.a.createdAt.localeCompare(y.a.createdAt))
  const widths = tool === 'marker' ? MARKER_WIDTHS : PEN_WIDTHS

  return (
    <div className="reader">
      <ReaderChrome workId={work.id} title={work.title} onTurn={(to) => go(to === 'next' ? 1 : -1)} place={page} pictures status={doc ? [t('reader.page', { page: String(page), total: String(doc.numPages) }), setlist ? list.status : timeLeft].filter(Boolean).join(' · ') : null}>
        <button aria-pressed={panel === 'pages'} disabled={!doc} onClick={() => setPanel(panel === 'pages' ? null : 'pages')}>
          {rt('pages.title')}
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
        <button
          aria-pressed={markup}
          disabled={flow}
          onClick={() => {
            setMarkup(!markup)
            if (markup) setTool('none')
          }}
        >
          {t('reader.markup')}
        </button>
        <button aria-pressed={panel === 'notes'} onClick={() => setPanel(panel === 'notes' ? null : 'notes')}>
          {t('reader.marks')}
        </button>
        <button onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))} aria-label={t('reader.zoomOut')}>
          −
        </button>
        <button onClick={() => setZoom((z) => Math.min(4, z + 0.25))} aria-label={t('reader.zoomIn')}>
          +
        </button>
        <button
          aria-pressed={flow}
          onClick={() => {
            const next = !flow
            setFlow(next)
            localStorage.setItem(FLOW_KEY, next ? '1' : '0')
            if (next) {
              // Marks sit on the picture of the page.
              setMarkup(false)
              setTool('none')
            }
          }}
        >
          {rt('pdf.flow')}
        </button>
        <button aria-pressed={pdfTrim} disabled={flow} onClick={() => setReaderPrefs({ pdfTrim: !pdfTrim })}>
          {rt('pdf.trim')}
        </button>
        {hasGuide && (
          <button aria-pressed={panel === 'guide'} onClick={() => setPanel(panel === 'guide' ? null : 'guide')}>
            {t('guide.title')}
          </button>
        )}
      </ReaderChrome>
      {markup && (
        <div className="markup-bar" role="toolbar" aria-label={t('reader.markup')}>
          {TOOLS.map((k) => (
            <button key={k} aria-pressed={tool === k} onClick={() => chooseTool(k)}>
              {t(`reader.tool.${k}` as StringKey)}
            </button>
          ))}
          {tool !== 'eraser' && tool !== 'note' && <ColorPicker value={colors[colorTool]} onChange={(c) => setColors({ ...colors, [colorTool]: c })} />}
          {(tool === 'pen' || tool === 'marker') && (
            <select aria-label={t('reader.lineSize')} value={sizeIx} onChange={(e) => setSizeIx(Number(e.target.value))}>
              {SIZES.map((k, i) => (
                <option key={k} value={i}>
                  {t(k)}
                </option>
              ))}
            </select>
          )}
          <button onClick={() => stepInk('undo')} disabled={!history.undo.length}>
            {t('reader.undo')}
          </button>
          <button onClick={() => stepInk('redo')} disabled={!history.redo.length}>
            {t('reader.redo')}
          </button>
          <label className="row">
            <input type="checkbox" checked={fingerDraws} onChange={(e) => setFingerDraws(e.target.checked)} />
            {t('reader.fingerDraws')}
          </label>
          {store.isLocal && <span className="muted">{t('reader.local')}</span>}
        </div>
      )}
      {error && <p className="error">{t('error.generic', { message: error })}</p>}
      <div className="reader-body">
        <button className="page-turn prev" disabled={!doc} onClick={() => go(-1)} aria-label={t('reader.prev')} />
        <div className="reader-stage">
          {flow && doc && <PdfFlow doc={doc} page={page} zoom={zoom} language={work.language} />}
          <div className="reader-host pdf" ref={box} style={flow ? { visibility: 'hidden' } : undefined}>
            <div className="pdf-trim" style={shown?.trim ? { width: shown.trim.width * shown.scale, height: shown.trim.height * shown.scale, ['--trim-x' as string]: `${-shown.trim.x * shown.scale}px`, ['--trim-y' as string]: `${-shown.trim.y * shown.scale}px` } : undefined} data-trimmed={shown?.trim ? '' : undefined}>
              <div
                className={`pdf-page tool-${tool}`}
                ref={pageBox}
                style={shown ? { width: shown.w * shown.scale, height: shown.h * shown.scale, ['--total-scale-factor' as string]: shown.scale } : undefined}
                onClick={pick}
                onPointerUp={() => tool === 'highlight' && setTimeout(highlightSelection, 0)}
              >
                <canvas ref={canvas} style={{ filter: pageFilter }} />
                {shown && (
                  <PdfMarkLayer
                    size={shown}
                    scale={shown.scale}
                    tool={tool}
                    color={colors[colorTool]}
                    width={widths[sizeIx]}
                    fingerDraws={fingerDraws}
                    marks={pageMarks}
                    strokes={ink}
                    onStrokes={changeInk}
                    onStylus={() => {
                      // The first touch of a stylus hands drawing over to it; the box in the toolbar hands it back.
                      if (stylusSeen.current) return false
                      stylusSeen.current = true
                      setFingerDraws(false)
                      return true
                    }}
                    onPoint={(x, y) => setEdit({ at: [x, y] })}
                    scroller={() => box.current}
                  />
                )}
                <div className="textLayer" ref={textDiv} />
                {shown &&
                  pageMarks.map((a) =>
                    a.kind === 'note' && a.data?.at ? (
                      <button
                        key={a.id}
                        className="pdf-pin"
                        style={{ left: a.data.at[0] * shown.scale, top: a.data.at[1] * shown.scale }}
                        aria-label={t('reader.openNote', { note: (a.note ?? '').slice(0, 80) })}
                        title={a.note ?? undefined}
                        onClick={() => setEdit({ id: a.id })}
                      />
                    ) : null
                  )}
                {shown && edit && editAt && (
                  <MarkEditor
                    key={'id' in edit ? edit.id : edit.at.join()}
                    mark={editing}
                    style={{ left: Math.max(0, Math.min(editAt[0] * shown.scale, shown.w * shown.scale - 260)), top: editAt[1] * shown.scale + 8 }}
                    onSave={saveNote}
                    onColor={(c) => editing && recolor(editing, c)}
                    onDelete={() => editing && removeMark(editing)}
                    onClose={() => setEdit(null)}
                  />
                )}
              </div>
            </div>
          </div>
          {back && (
            <button className="jump-back" onClick={() => setPage(back.from)}>
              {t('reader.backTo', { page: String(back.from) })}
            </button>
          )}
          {prefs.ruler.on && <ReadingRuler ref={ruler} lines={prefs.ruler.lines} dim={prefs.ruler.dim} />}
        </div>
        <button className="page-turn next" disabled={!doc} onClick={() => go(1)} aria-label={t('reader.next')} />
        {panel === 'search' && hits && (
          <aside className="reader-panel" aria-label={t('reader.search')}>
            <h2>{t('reader.search')}</h2>
            {hits.length === 0 && <p className="muted">{t('reader.noResults')}</p>}
            <ul className="plain">
              {hits.map((h) => (
                <li key={h}>
                  <button className="link" onClick={() => jumpTo(h)}>
                    {t('reader.page', { page: String(h), total: String(doc?.numPages ?? 0) })}
                  </button>
                </li>
              ))}
            </ul>
          </aside>
        )}
        {panel === 'pages' && doc && (
          <aside className="reader-panel" aria-label={rt('pages.title')}>
            <h2>{rt('pages.title')}</h2>
            <PageGrid total={doc.numPages} page={page - 1} picture={(i) => smallPage(doc, i + 1)} free onOpen={(i) => jumpTo(i + 1)} />
          </aside>
        )}
        {panel === 'guide' && (
          <aside className="reader-panel" aria-label={t('guide.title')}>
            {/* The pages before the open one are behind the reader; the open page is not. */}
            <GuidePanel source={{ fileId: file.id, place: () => ({ page, fraction: doc?.numPages ? (page - 1) / doc.numPages : 0 }) }} placeKey={String(page)} />
          </aside>
        )}
        {panel === 'notes' && (
          <aside className="reader-panel" aria-label={t('reader.marks')}>
            <h2>{t('reader.marks')}</h2>
            {listed.length === 0 && <p className="muted">{t('reader.noMarks')}</p>}
            {!store.isLocal && listed.some(({ a, page: at }) => at && a.data) && (
              <button onClick={() => void downloadCopy()} disabled={copying} aria-busy={copying} title={t('reader.downloadCopyHint')}>
                {t('reader.downloadCopy')}
              </button>
            )}
            <ul className="plain">
              {listed.map(({ a, page: at }) => (
                <li key={a.id} className="note">
                  <div className="row">
                    {at ? (
                      <button className="link" onClick={() => jumpTo(Math.min(doc?.numPages ?? at, at))}>
                        {t('reader.pageN', { page: String(at) })}
                      </button>
                    ) : null}
                    <span className="muted">{t(`reader.kind.${a.kind}` as StringKey)}</span>
                  </div>
                  {a.text && <blockquote>{a.text}</blockquote>}
                  {a.kind !== 'drawing' && (
                    <textarea
                      rows={2}
                      aria-label={t('reader.notePrompt')}
                      placeholder={t('reader.notePrompt')}
                      defaultValue={a.note ?? ''}
                      key={a.note ?? ''}
                      onBlur={(e) => {
                        const note = e.target.value
                        if (note !== (a.note ?? '')) store.update(a.id, { note }).then(() => setMarks((list) => list.map((x) => (x.id === a.id ? { ...x, note } : x))), fail)
                      }}
                    />
                  )}
                  <button onClick={() => removeMark(a)}>{t('reader.delete')}</button>
                </li>
              ))}
            </ul>
          </aside>
        )}
      </div>
    </div>
  )
}
