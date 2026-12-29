/**
 * The reader page that runs inside the app's WebView: EPUB, FB2 and MOBI through foliate-js,
 * PDF through pdf.js, and CBZ comics as plain images. Locators match the web app, so a place
 * saved on a phone opens in the same place in a browser: a CFI for reflowable books, "page:<n>"
 * for PDFs and comics.
 */
import { unzipSync } from 'fflate'
import 'foliate-js/view.js'
import { Overlayer } from 'foliate-js/overlayer.js'
import type { RelocateDetail, TocItem, View } from 'foliate-js/view.js'
import { TAP_LAYOUTS, tapAt } from '../../packages/api-client/src/taps'
import type { Annotation, InkStroke } from '@biblionox/api-client'
import { GlobalWorkerOptions, TextLayer, getDocument, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { convertBook, convertPage, type ChineseConverter, type ChineseTarget } from '../../web/src/readers/chinese'
import { pageNames, type Box } from '../../web/src/readers/comic'
import { panelsOf, panelView } from '../../web/src/readers/comic-panels'
import { MarkSurface } from '../../web/src/readers/pdf-mark-surface'
import { hitRects, mergeRects, type Rect } from '../../web/src/readers/pdf-marks'
import { READALOUD_CSS, ReadAloud, type Speaker } from '../../web/src/readers/readaloud'
import { pageFromLocator, type FromReader, type PhoneMarkTool, type ReaderLook, type TocEntry, type ToReader } from '../src/reader/protocol'

declare global {
  interface Window {
    ReactNativeWebView?: { postMessage(data: string): void }
    reader: { receive(msg: ToReader): void }
    __PDF_WORKER__: string
    /** Put here by the app before the first book that needs it. */
    chineseConverter?: (target: ChineseTarget) => ChineseConverter
  }
}

declare const READER_DEBUG: boolean
/** The dyslexia font's rules with the font in them. */
declare const DYSLEXIA_CSS: string
const HIGHLIGHT = '#f5c542'
const root = document.getElementById('root')!
const send = (msg: FromReader) => window.ReactNativeWebView?.postMessage(JSON.stringify(msg))

let chunks: string[] = []
let look: ReaderLook = { bg: '#fff', text: '#000', accent: '#36c', fontSize: 100, flow: 'paginated', rtl: false, panels: false }
let current: { turn(dir: 'next' | 'prev'): void; goto(target: string): void; setLook(): void; highlights?(locators: string[]): void; highlightSelection?(): void; marks?(marks: Annotation[]): void; markTool?(msg: Extract<ToReader, { type: 'markTool' }>): void; markStep?(dir: 'undo' | 'redo'): void; aloud?(action: 'toggle' | 'next' | 'prev' | 'stop'): void } | null =
  null

function bytes(): Uint8Array {
  const out: Uint8Array[] = []
  let size = 0
  for (const c of chunks) {
    const bin = atob(c)
    const arr = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i)
    out.push(arr)
    size += arr.length
  }
  chunks = []
  const all = new Uint8Array(size)
  let at = 0
  for (const a of out) {
    all.set(a, at)
    at += a.length
  }
  return all
}

function applyPageColors() {
  document.documentElement.style.background = look.bg
  document.body.style.color = look.text
}

/** Taps on the outer thirds turn pages; the middle shows or hides the app's controls. */
/** What a tap at this spot of the screen does. */
const tapped = (x: number, y: number, rtl: boolean) => tapAt(look.taps ?? TAP_LAYOUTS.sides, x, y, window.innerWidth, window.innerHeight, rtl)

function flatToc(items: TocItem[] | null | undefined, depth = 0, out: TocEntry[] = []): TocEntry[] {
  for (const i of items ?? []) {
    out.push({ label: i.label?.trim() ?? '', href: i.href, depth })
    flatToc(i.subitems, depth + 1, out)
  }
  return out
}

// Read aloud: the page finds the sentences, the app speaks them with the phone's voices.

const speaking = new Map<number, (error?: string) => void>()
let sentence = 0

const phoneSpeaker: Speaker = {
  speak(text, lang, signal) {
    return new Promise<void>((resolve, reject) => {
      const id = ++sentence
      const done = (error?: string) => {
        if (!speaking.delete(id)) return
        if (error) reject(new Error(error))
        else resolve()
      }
      speaking.set(id, done)
      signal.addEventListener(
        'abort',
        () => {
          if (!speaking.has(id)) return
          send({ type: 'hush' })
          done()
        },
        { once: true }
      )
      send({ type: 'say', id, text, lang })
    })
  }
}

// Reflowable books

/** The open section and how far into it the reader is, which is exact where a fraction of the whole book is not. The same sum as the web reader's. */
function sectionPlace(view: View, d: RelocateDetail): { href: string; within: number } | undefined {
  const index = d.section?.current
  if (index === undefined) return undefined
  const starts = view.getSectionFractions?.() ?? []
  const id = view.book.sections?.[index]?.id
  if (typeof id !== 'string' || starts[index + 1] === undefined || starts[index + 1] <= starts[index]) return undefined
  return { href: id, within: Math.min(1, Math.max(0, (d.fraction - starts[index]) / (starts[index + 1] - starts[index]))) }
}

async function openFoliate(data: Uint8Array, name: string, locator: string | null, fraction: number, highlights: string[]) {
  const view = document.createElement('foliate-view') as View
  root.append(view)
  let marks = highlights
  await view.open(new File([data as BlobPart], name))
  const target = look.chinese ?? 'book'
  const convert = target === 'book' ? undefined : window.chineseConverter?.(target)
  const language = [view.book.metadata?.language].flat()[0]
  if (convert && target !== 'book') convertBook(view.book, convert, target, language)
  const css = () => `
    ${look.font === 'OpenDyslexic' ? DYSLEXIA_CSS : ''}
    html { color-scheme: light dark; }
    html, body { background: ${look.bg} !important; color: ${look.text} !important; }
    body { font-size: ${look.fontSize}% !important; }
    ${look.font && look.font !== 'publisher' ? `body, p, li, blockquote, dd { font-family: ${look.font}, serif !important; }` : ''}
    a:any-link { color: ${look.accent} !important; }
    img, svg { max-width: 100%; }
    ${READALOUD_CSS}`
  const setLook = () => {
    applyPageColors()
    // Other characters: the book is opened again at the same place, as its pages are laid out anew.
    if ((look.chinese ?? 'book') !== target) {
      const at = view.lastLocation
      current?.aloud?.('stop')
      current = null
      view.close()
      view.remove()
      openFoliate(data, name, at?.cfi ?? locator, at?.fraction ?? fraction, marks).catch((e: Error) => send({ type: 'error', message: e.message }))
      return
    }
    view.renderer.setAttribute('flow', look.flow)
    view.renderer.setAttribute('gap', '6%')
    view.renderer.setAttribute('margin', '32px')
    view.renderer.setStyles(css())
  }
  setLook()
  view.addEventListener('relocate', (e) => {
    const d = (e as CustomEvent<RelocateDetail>).detail
    // A chapter with no pages laid out yet has no place; the reader tells it again once it has.
    if (!Number.isFinite(d.fraction)) return
    send({ type: 'relocate', fraction: d.fraction, locator: d.cfi, label: d.tocItem?.label ?? null, page: null, pages: null, section: sectionPlace(view, d) })
  })
  view.addEventListener('draw-annotation', (e) => {
    const { draw } = (e as CustomEvent<{ draw: (f: unknown, o: unknown) => void }>).detail
    draw(Overlayer.highlight, { color: HIGHLIGHT })
  })
  view.addEventListener('create-overlay', () => {
    for (const m of marks) void view.addAnnotation({ value: m })
  })
  const onTap = (x: number, y: number) => {
    const action = tapped(x, y, view.book.dir === 'rtl')
    if (action === 'menu') send({ type: 'tap' })
    else if (action !== 'none') void (action === 'next' ? view.next() : view.prev())
  }
  // The margins around the words; a chapter is a document of its own and tells of its own taps.
  view.addEventListener('click', (e) => onTap((e as MouseEvent).clientX, (e as MouseEvent).clientY))
  view.addEventListener('load', (e) => {
    const { doc } = (e as CustomEvent<{ doc: Document }>).detail
    if (convert && target !== 'book') convertPage(doc, convert, target, language)
    doc.addEventListener('selectionchange', () => {
      const text = doc.getSelection()?.toString().trim() ?? ''
      send({ type: 'selection', text: text || null })
    })
    doc.addEventListener('click', (ev) => {
      if (doc.getSelection()?.toString()) return
      const w = doc.defaultView?.innerWidth ?? window.innerWidth
      // Inside a paginated column the x is relative to the whole section; use the screen position.
      const at = ev as MouseEvent
      onTap(at.screenX || at.clientX % w, at.screenY || at.clientY)
    })
  })
  // A place saved by a reader that writes it another way can't be opened here: go by how far through it was.
  if (locator?.startsWith('epubcfi(')) await view.init({ lastLocation: locator })
  else if (fraction > 0) await view.goToFraction(fraction)
  else await view.init({ showTextStart: true })
  for (const m of marks) void view.addAnnotation({ value: m })
  send({ type: 'opened', toc: flatToc(view.book.toc), pages: null })
  const aloud = new ReadAloud(view, phoneSpeaker, (state, text, error) => send({ type: 'aloud', state, text, error }))
  current = {
    aloud(action) {
      if (action === 'stop') return aloud.stop()
      if (action !== 'toggle') return aloud.skip(action === 'next' ? 1 : -1)
      if (aloud.state !== 'stopped') return aloud.toggle()
      const sel = view.renderer.getContents()[0]?.doc.getSelection()
      const from = sel && !sel.isCollapsed ? sel.getRangeAt(0).cloneRange() : null
      sel?.removeAllRanges()
      void aloud.start(from)
    },
    turn: (dir) => void (dir === 'next' ? view.next() : view.prev()),
    goto: (target) => void view.goTo(target).catch((e: Error) => send({ type: 'error', message: e.message })),
    setLook,
    highlights(locators) {
      for (const m of marks) void view.deleteAnnotation({ value: m })
      marks = locators
      for (const m of marks) void view.addAnnotation({ value: m })
    },
    highlightSelection() {
      for (const { doc, index } of view.renderer.getContents()) {
        const sel = doc.getSelection()
        if (!sel || sel.isCollapsed) continue
        const range = sel.getRangeAt(0)
        const cfi = view.getCFI(index, range)
        const text = sel.toString().trim()
        sel.removeAllRanges()
        marks = [...marks, cfi]
        void view.addAnnotation({ value: cfi })
        send({ type: 'highlighted', locator: cfi, text })
        return
      }
    }
  }
}

// Page-based books: PDFs and comics share one pager.

/**
 * busy: something else has the touch (a drawing tool, selected words), so taps and swipes don't turn the page.
 * within: moves inside the page (to its next panel) and says so, or false when it is the page's turn.
 */
function pager(count: number, start: number, show: (page: number, from?: 'next' | 'prev') => void, onChange: (page: number) => void, busy: () => boolean = () => false, within: (dir: 'next' | 'prev') => boolean = () => false) {
  let page = Math.min(Math.max(1, start), count)
  const go = (p: number, from?: 'next' | 'prev') => {
    page = Math.min(Math.max(1, p), count)
    show(page, from)
    onChange(page)
  }
  const turn = (dir: 'next' | 'prev') => {
    if (!within(dir)) go(page + (dir === 'next' ? 1 : -1), dir)
  }
  // Whether the touch began on selected words: by the time it ends, the tap has cleared them.
  let held = false
  root.addEventListener('click', (ev) => {
    if (held || busy()) return
    const action = tapped(ev.clientX, ev.clientY, look.rtl)
    if (action === 'menu') send({ type: 'tap' })
    else if (action !== 'none') turn(action)
  })
  let x0 = 0
  root.addEventListener(
    'touchstart',
    (e) => {
      x0 = e.touches[0].clientX
      held = busy()
    },
    { passive: true }
  )
  root.addEventListener(
    'touchend',
    (e) => {
      const dx = e.changedTouches[0].clientX - x0
      if (Math.abs(dx) < 60 || held || busy()) return
      turn(dx < 0 !== look.rtl ? 'next' : 'prev')
    },
    { passive: true }
  )
  go(page)
  return {
    turn,
    goto: (target: string) => go(pageFromLocator(target) ?? Number(target)),
    rerender: () => show(page)
  }
}

function startPage(count: number, locator: string | null, fraction: number) {
  return pageFromLocator(locator) ?? Math.max(1, Math.round(fraction * count))
}

function reportPage(page: number, count: number) {
  send({ type: 'relocate', fraction: count ? page / count : 0, locator: `page:${page}`, label: null, page, pages: count })
}

async function openPdf(data: Uint8Array, locator: string | null, fraction: number, given: Annotation[]) {
  GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([window.__PDF_WORKER__], { type: 'text/javascript' }))
  const doc: PDFDocumentProxy = await getDocument({ data }).promise
  // The page, with its marks and its words (invisible, for selecting) laid over the picture of it.
  const sheet = document.createElement('div')
  sheet.className = 'pdf-page'
  const canvas = document.createElement('canvas')
  canvas.className = 'page'
  const words = document.createElement('div')
  words.className = 'textLayer'
  sheet.append(canvas)
  root.append(sheet)

  let marks = given.filter((a) => a.kind !== 'drawing')
  // Each page's drawing, as the app gave it and as it has been drawn on since.
  const ink = new Map<number, InkStroke[]>()
  for (const a of given) {
    const n = a.kind === 'drawing' ? pageFromLocator(a.locator) : null
    if (n) ink.set(n, [...(ink.get(n) ?? []), ...(a.data?.strokes ?? [])])
  }
  let shown = 0
  let view = { w: 1, h: 1, scale: 1 }
  let tool: { tool: PhoneMarkTool; color: string; width: number; fingerDraws: boolean } = { tool: 'none', color: '#1f1f1f', width: 2, fingerDraws: true }
  let history: { undo: InkStroke[][]; redo: InkStroke[][] } = { undo: [], redo: [] }
  let stylus = false
  const pins: HTMLElement[] = []
  // The app sends only this copy's marks.
  const onPage = () => marks.filter((a) => pageFromLocator(a.locator) === shown)
  const size = (): [number, number] => [view.w, view.h]

  const surface = new MarkSurface(sheet, {
    onStrokes(next) {
      history = { undo: [...history.undo.slice(-99), ink.get(shown) ?? []], redo: [] }
      putInk(next, true)
    },
    onStylus() {
      if (stylus) return false
      stylus = true
      tool = { ...tool, fingerDraws: false }
      send({ type: 'stylus' })
      return true
    },
    onPoint: (x, y) => send({ type: 'markPoint', page: shown, size: size(), at: [Math.round(x * 10) / 10, Math.round(y * 10) / 10] })
  })
  sheet.append(words)

  function redraw() {
    surface.update({ size: view, scale: view.scale, ...tool, marks: onPage(), strokes: ink.get(shown) ?? [], label: '' })
    for (const p of pins.splice(0)) p.remove()
    for (const a of onPage()) {
      if (a.kind !== 'note' || !a.data?.at) continue
      const pin = document.createElement('button')
      pin.className = 'pdf-pin'
      pin.style.left = `${a.data.at[0] * view.scale}px`
      pin.style.top = `${a.data.at[1] * view.scale}px`
      pin.setAttribute('aria-label', a.note ?? '')
      pin.addEventListener('click', (e) => {
        e.stopPropagation()
        send({ type: 'markTap', id: a.id })
      })
      pins.push(pin)
      sheet.append(pin)
    }
  }
  function putInk(next: InkStroke[], changed: boolean) {
    ink.set(shown, next)
    redraw()
    send({ type: 'ink', page: shown, size: size(), strokes: next, canUndo: history.undo.length > 0, canRedo: history.redo.length > 0, changed })
  }
  // A tap on a highlight opens it instead of turning the page.
  sheet.addEventListener('click', (e) => {
    if (tool.tool !== 'none' || !window.getSelection()?.isCollapsed) return
    const box = sheet.getBoundingClientRect()
    const hit = onPage().find((a) => a.kind === 'highlight' && hitRects((a.data?.rects ?? []) as Rect[], (e.clientX - box.left) / view.scale, (e.clientY - box.top) / view.scale))
    if (!hit) return
    e.stopPropagation()
    send({ type: 'markTap', id: hit.id })
  })
  const selected = () => {
    const sel = window.getSelection()
    return sel && !sel.isCollapsed && words.contains(sel.anchorNode) ? sel : null
  }
  document.addEventListener('selectionchange', () => send({ type: 'selection', text: selected()?.toString().trim() || null }))

  let task: RenderTask | null = null
  let text: TextLayer | null = null
  // One drawing on the canvas at a time: starting while the last one is still stopping fails and leaves the old page up.
  let painting: Promise<unknown> = Promise.resolve()
  let turn = 0
  const show = async (n: number) => {
    const mine = ++turn
    task?.cancel()
    text?.cancel()
    const p = await doc.getPage(n)
    await painting
    if (mine !== turn) return
    const base = p.getViewport({ scale: 1 })
    const fit = Math.min(window.innerWidth / base.width, window.innerHeight / base.height)
    const dpr = window.devicePixelRatio || 1
    const vp = p.getViewport({ scale: fit * dpr })
    canvas.width = vp.width
    canvas.height = vp.height
    canvas.style.width = `${vp.width / dpr}px`
    canvas.style.height = `${vp.height / dpr}px`
    sheet.style.width = `${base.width * fit}px`
    sheet.style.height = `${base.height * fit}px`
    sheet.style.setProperty('--total-scale-factor', String(fit))
    view = { w: base.width, h: base.height, scale: fit }
    if (shown !== n) history = { undo: [], redo: [] }
    shown = n
    words.replaceChildren()
    putInk(ink.get(n) ?? [], false)
    task = p.render({ canvas, viewport: vp })
    painting = task.promise.catch(() => undefined)
    await painting
    if (mine !== turn) return
    text = new TextLayer({ textContentSource: p.streamTextContent(), container: words, viewport: p.getViewport({ scale: fit }) })
    await text.render().catch(() => undefined)
  }
  const outline = (await doc.getOutline().catch(() => null)) ?? []
  const toc: TocEntry[] = []
  const walk = async (items: typeof outline, depth: number) => {
    for (const i of items) {
      let page: number | null = null
      try {
        const dest = typeof i.dest === 'string' ? await doc.getDestination(i.dest) : i.dest
        if (dest?.[0]) page = (await doc.getPageIndex(dest[0] as never)) + 1
      } catch {
        page = null
      }
      if (page) toc.push({ label: i.title, href: `page:${page}`, depth })
      await walk(i.items ?? [], depth + 1)
    }
  }
  await walk(outline, 0)
  applyPageColors()
  const p = pager(
    doc.numPages,
    startPage(doc.numPages, locator, fraction),
    (n) => void show(n),
    (n) => reportPage(n, doc.numPages),
    () => tool.tool !== 'none' || !!selected()
  )
  send({ type: 'opened', toc, pages: doc.numPages })
  current = {
    turn: p.turn,
    goto: p.goto,
    setLook: applyPageColors,
    marks(next) {
      marks = next.filter((a) => a.kind !== 'drawing')
      redraw()
    },
    markTool(msg) {
      tool = { tool: msg.tool, color: msg.color, width: msg.width, fingerDraws: msg.fingerDraws }
      redraw()
    },
    markStep(dir) {
      const to = dir === 'undo' ? 'redo' : 'undo'
      const back = history[dir][history[dir].length - 1]
      if (!back) return
      history = { ...history, [dir]: history[dir].slice(0, -1), [to]: [...history[to], ink.get(shown) ?? []] }
      putInk(back, true)
    },
    highlightSelection() {
      const sel = selected()
      if (!sel) return
      const box = sheet.getBoundingClientRect()
      const rects = mergeRects([...sel.getRangeAt(0).getClientRects()].map((r): Rect => [(r.left - box.left) / view.scale, (r.top - box.top) / view.scale, r.width / view.scale, r.height / view.scale]))
      const quote = sel.toString().replace(/\s+/g, ' ').trim().slice(0, 2000)
      sel.removeAllRanges()
      if (rects.length) send({ type: 'highlighted', locator: `page:${shown}`, text: quote, data: { size: size(), rects } })
    }
  }
  window.addEventListener('resize', p.rerender)
}

function openComic(data: Uint8Array, locator: string | null, fraction: number) {
  const files = unzipSync(data, { filter: (f) => /\.(jpe?g|png|gif|webp|avif|bmp)$/i.test(f.name) })
  const names = pageNames(Object.keys(files))
  if (!names.length) throw new Error('No pages found in this archive')
  const urls = names.map((n) => URL.createObjectURL(new Blob([files[n] as BlobPart])))
  const img = document.createElement('img')
  img.className = 'page'
  img.alt = ''
  const sheet = document.createElement('div')
  const light = document.createElement('div')
  light.className = 'panel-light'
  sheet.append(img)
  root.append(sheet)
  // Load the next page early so turning feels instant.
  const ahead = new Image()

  // Reading by panel: the panels of the open page, and the one on screen. None shows the page whole.
  let open = 0
  let panels: Box[] = []
  let at = 0
  const known = new Map<string, Promise<Box[]>>()
  const panelsFor = (n: number) => {
    const key = `${n} ${look.rtl}`
    const asked = known.get(key) ?? panelsOf(urls[n - 1], look.rtl)
    known.set(key, asked)
    return asked
  }
  const draw = () => {
    const panel = look.panels ? panels[at] : undefined
    sheet.className = panel ? 'panel-page' : ''
    // Without a box of its own, the wrapper leaves the page to be fitted as if it weren't there.
    sheet.style.cssText = panel ? '' : 'display: contents'
    if (!panel) return light.remove()
    const v = panelView(panel, { width: img.naturalWidth, height: img.naturalHeight }, { width: window.innerWidth, height: window.innerHeight })
    Object.assign(sheet.style, { width: `${v.width}px`, height: `${v.height}px`, transform: `translate(${v.x}px, ${v.y}px)` })
    Object.assign(light.style, { left: `${panel.x * 100}%`, top: `${panel.y * 100}%`, width: `${panel.width * 100}%`, height: `${panel.height * 100}%` })
    sheet.append(light)
  }
  const openPage = async (n: number, from?: 'next' | 'prev') => {
    open = n
    panels = []
    img.src = urls[n - 1]
    draw()
    if (n < urls.length) ahead.src = urls[n]
    if (!look.panels) return
    const right = look.rtl
    const boxes = await panelsFor(n)
    await img.decode().catch(() => undefined)
    // Turned on, or read the other way, while the page was looked at.
    if (open !== n || look.rtl !== right || !look.panels) return
    panels = boxes
    at = from === 'prev' ? Math.max(0, boxes.length - 1) : 0
    draw()
    if (n < urls.length) void panelsFor(n + 1)
  }
  let shownAs = `${look.panels} ${look.rtl}`
  applyPageColors()
  const p = pager(
    urls.length,
    startPage(urls.length, locator, fraction),
    (n, from) => void openPage(n, from),
    (n) => reportPage(n, urls.length),
    undefined,
    (dir) => {
      const to = at + (dir === 'next' ? 1 : -1)
      if (!look.panels || !panels[to]) return false
      at = to
      draw()
      return true
    }
  )
  window.addEventListener('resize', draw)
  send({ type: 'opened', toc: [], pages: urls.length })
  current = {
    turn: p.turn,
    goto: p.goto,
    setLook() {
      applyPageColors()
      const now = `${look.panels} ${look.rtl}`
      if (now !== shownAs) p.rerender()
      shownAs = now
    }
  }
}

window.reader = {
  receive(msg) {
    try {
      switch (msg.type) {
        case 'chunk':
          chunks.push(msg.data)
          break
        case 'open': {
          look = msg.look
          const data = bytes()
          const run =
            msg.format === 'pdf'
              ? openPdf(data, msg.locator, msg.fraction, msg.marks ?? [])
              : msg.format === 'comic'
                ? Promise.resolve(openComic(data, msg.locator, msg.fraction))
                : openFoliate(data, msg.name, msg.locator, msg.fraction, msg.highlights)
          run.catch((e: Error) => send({ type: 'error', message: e.message + (READER_DEBUG ? ` ${e.stack}` : '') }))
          break
        }
        case 'look':
          look = msg.look
          current?.setLook()
          break
        case 'goto':
          current?.goto(msg.target)
          break
        case 'turn':
          current?.turn(msg.dir)
          break
        case 'highlights':
          current?.highlights?.(msg.locators)
          break
        case 'highlightSelection':
          current?.highlightSelection?.()
          break
        case 'marks':
          current?.marks?.(msg.marks)
          break
        case 'markTool':
          current?.markTool?.(msg)
          break
        case 'markStep':
          current?.markStep?.(msg.dir)
          break
        case 'aloud':
          current?.aloud?.(msg.do)
          break
        case 'said':
          speaking.get(msg.id)?.(msg.error)
          break
      }
    } catch (e) {
      send({ type: 'error', message: (e as Error).message })
    }
  }
}

send({ type: 'ready' })
