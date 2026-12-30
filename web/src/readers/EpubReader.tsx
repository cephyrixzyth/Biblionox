import type { Annotation, MarkStyleName, OthersPassage } from '@biblionox/api-client'
import { FootnoteHandler, type FootnoteRender } from 'foliate-js/footnotes.js'
import type { RelocateDetail, TocItem, View } from 'foliate-js/view.js'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useApp } from '../context'
import { t } from '../i18n'
import { AnnotationStore } from '../lib/annotations'
import { fontFaceCss, loadFonts, type LoadedFont } from '../lib/fonts'
import { convertBook, convertPage, loadChinese } from './chinese'
import { DYSLEXIA_FONT, dyslexiaFontCss } from './dyslexiaFont'
import { readerPrefs, setReaderPrefs, useReaderPrefs } from '../lib/prefs'
import { loadFile } from '../lib/offline'
import { progressSaver, useSaveOnLeave } from '../lib/progress'
import { usePlayer } from '../player/Player'
import { ShareHighlight } from '../share/ShareHighlight'
import { TopicEditor } from '../tools/TopicEditor'
import { useTimeLeft } from '../lib/timeLeft'
import { buildTimeline } from '../player/timeline'
import { READALONG_CSS, ReadAlongController } from '../readalong/controller'
import { placeSentences, sentenceAt, type TimedSentence } from '../readalong/timing'
import { GuidePanel } from './GuidePanel'
import { toggleFullscreen, useReaderKeys } from './keys'
import { tapPage } from './taps'
import { contextOf, LookupPanel, readingFeatures, type Selection } from './LookupPanel'
import { grainImage, lookCss, lookFor, MARGIN_LAYOUT, pageColours, DEFAULT_LOOK, type PageLook } from './pageLook'
import { PageLookSettings } from './PageLookSettings'
import { READALOUD_CSS } from './readaloud'
import { ReadAloudBar, useReadAloud } from './ReadAloudBar'
import { href } from '../router'
import { hasPictureFiles } from './pictureList'
import { Pictures } from './Pictures'
import { pictureAt, PictureZoom, type OpenPicture } from './PictureZoom'
import { SpeedReader } from './SpeedReader'
import { hasNarration } from './narrator'
import { NarratorBar } from './NarratorBar'
import { paintWordStarts } from './wordStarts'
import { cleanUp } from './cleanUp'
import { hardWordAt, markHardWords } from './hardWords'
import { HardHint, type OpenHint } from './HardHint'
import { rt } from '../lib/readingText'
import { mk } from '../lib/marksText'
import { MarkStyle, type MarkLook } from './MarkStyle'
import { OthersMarks, useOthersMarks } from './OthersMarks'
import { drawnMark, drawStyle, styleData, styleOf } from './markStyles'
import { watchJumps } from './jumpBack'
import { PageJump } from './PageJump'
import { MARK_COLORS } from './pdf-marks'
import { ReaderChrome } from './ReaderChrome'
import type { ReaderProps } from './ReaderPage'
import { ReadingRuler, type RulerHandle } from './ReadingRuler'

export interface EpubSettings {
  flow: 'paginated' | 'scrolled'
  fontSize: number
  lineHeight: number
  /** publisher, serif, sans-serif, monospace, or the family name of an uploaded font. */
  font: string
}

const SETTINGS_KEY = 'biblionox.epub'
const DEFAULTS: EpubSettings = { flow: 'paginated', fontSize: 100, lineHeight: 1.5, font: 'publisher' }
/** Someone else's mark: a thin grey line, so it isn't taken for one's own. */
const othersMark = (p: OthersPassage) => ({ value: p.locator, color: '#8a8a8a', style: 'underline' as const })
/** The notes that can be drawn on the page: those placed by a CFI. One an e-reader wrote its own way is only listed. */
const drawable = (list: Annotation[]) => list.filter((a) => a.locator?.startsWith('epubcfi('))

export function loadSettings(): EpubSettings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') }
  } catch {
    return DEFAULTS
  }
}

/** CSS injected into each book page, so text follows the app theme and the reader's settings. */
const GENERIC = ['serif', 'sans-serif', 'monospace']

export function bookCss(s: EpubSettings, colors: { bg: string; text: string; accent: string }, fontFaces = '', look: PageLook = DEFAULT_LOOK): string {
  // A font's name comes from an uploaded file; nothing in it may end the quoted name early.
  const family = GENERIC.includes(s.font) ? s.font : `"${s.font.replace(/["\\\n\r\f]/g, '')}", serif`
  if (s.font === DYSLEXIA_FONT && !fontFaces.includes(`"${DYSLEXIA_FONT}"`)) fontFaces += dyslexiaFontCss()
  const font = s.font === 'publisher' ? '' : `font-family: ${family} !important;`
  return `
    ${fontFaces}
    html { color-scheme: light dark; }
    html, body { background: ${colors.bg} !important; color: ${colors.text} !important; }
    body { font-size: ${s.fontSize}% !important; ${font} }
    p, li, blockquote, dd { line-height: ${s.lineHeight} !important; ${font} }
    a:any-link { color: ${colors.accent} !important; }
    img, svg { max-width: 100%; }
    ${lookCss(look)}
  `
}

/** E-paper is always black on white, whatever page theme was chosen. */
function pageLook(workId: string): PageLook {
  const look = lookFor(readerPrefs(), workId)
  return readerPrefs().eink ? { ...look, theme: 'app', texture: 'none' } : look
}

/** Whether pages may move as they turn: not on e-paper, nor for someone who asked for less motion. */
const movesPages = () => !readerPrefs().eink && !matchMedia('(prefers-reduced-motion: reduce)').matches

function themeColors(look: PageLook) {
  if (readerPrefs().eink) return { bg: '#ffffff', text: '#000000', accent: '#000000' }
  if (look.theme !== 'app') return pageColours({ ...look, theme: look.theme })
  const cs = getComputedStyle(document.documentElement)
  const v = (n: string, d: string) => cs.getPropertyValue(n).trim() || d
  return { bg: v('--bg', '#fff'), text: v('--text', '#000'), accent: v('--accent', '#36c') }
}

type Panel = null | 'pictures' | 'toc' | 'search' | 'notes' | 'settings' | 'define' | 'translate' | 'guide'
const panelName = (panel: NonNullable<Panel>): string =>
  panel === 'pictures'
    ? rt('pics.title')
    : t(({ toc: 'reader.contents', search: 'reader.search', notes: 'reader.highlights', settings: 'reader.settings', define: 'reader.define', translate: 'reader.translate', guide: 'guide.title' } as const)[panel])

export default function EpubReader({ work, edition, holding, file, start, readAlong, find }: ReaderProps) {
  const { client } = useApp()
  const player = usePlayer()
  const [ready, setReady] = useState(false)
  const [raOn, setRaOn] = useState(!!readAlong?.autoStart)
  const [sentences, setSentences] = useState<TimedSentence[] | null>(null)
  const [raError, setRaError] = useState<string | null>(null)
  const [nowReading, setNowReading] = useState<TimedSentence | null>(null)
  const controller = useRef<ReadAlongController | null>(null)
  const autoStarted = useRef(false)
  const host = useRef<HTMLDivElement>(null)
  const viewRef = useRef<View | null>(null)
  const [settings, setSettings] = useState(loadSettings)
  const [fixed, setFixed] = useState(false)
  const [narrated, setNarrated] = useState(false)
  const [narrating, setNarrating] = useState(false)
  const openPages = useRef<{ doc: Document; index: number }[]>([])
  const [jumped, setJumped] = useState<RelocateDetail | null>(null)
  const jumps = useRef<ReturnType<typeof watchJumps> | null>(null)
  const [loc, setLoc] = useState<RelocateDetail | null>(null)
  const [toc, setToc] = useState<TocItem[]>([])
  const [panel, setPanel] = useState<Panel>(null)
  const [hint, setHint] = useState<OpenHint | null>(null)
  const bookLanguage = work.language ?? edition.language ?? 'en'
  const [error, setError] = useState<string | null>(null)
  const [annotations, setAnnotations] = useState<Annotation[]>([])
  const [topicNames, setTopicNames] = useState<string[]>([])
  const [results, setResults] = useState<{ cfi: string; text: string }[] | null>(null)
  const [query, setQuery] = useState(find?.words ?? '')
  const store = useMemo(() => new AnnotationStore(client, work.id), [client, work.id])
  const saver = useMemo(() => progressSaver(client, holding.id), [client, holding.id])
  useSaveOnLeave(saver)
  const annotationsRef = useRef<Annotation[]>([])
  const goneToFirst = useRef(false)
  const searchRun = useRef(0)
  annotationsRef.current = annotations
  const otherMarks = useOthersMarks(holding.id)
  const others = useRef<OthersPassage[]>([])
  /** Others' passages, but for those at the very place of one's own mark: that one keeps its look. */
  const othersShown = () => {
    const mine = new Set(annotationsRef.current.map((a) => a.locator))
    return others.current.filter((p) => p.locator.startsWith('epubcfi(') && !mine.has(p.locator))
  }
  const prefs = useReaderPrefs()
  // As text, so the book is only laid out again when something about its pages changed.
  const look = JSON.stringify(lookFor(prefs, work.id))
  const { writing, chinese } = lookFor(prefs, work.id)
  /** Where the reader was when the way the lines run was changed, which opens the book again. */
  const reopenAt = useRef<{ file: string; cfi: string } | null>(null)
  const ownLook = lookFor(prefs, work.id)
  const stage = prefs.eink ? undefined : { backgroundColor: ownLook.theme === 'app' ? undefined : pageColours({ ...ownLook, theme: ownLook.theme }).bg, backgroundImage: grainImage(ownLook.texture) }
  const [fonts, setFonts] = useState<LoadedFont[]>([])
  const fontsRef = useRef<LoadedFont[]>([])
  fontsRef.current = fonts
  const [selection, setSelection] = useState<Selection | null>(null)
  const selectionRange = useRef<Range | null>(null)
  const [picture, setPicture] = useState<OpenPicture | null>(null)
  const [note, setNote] = useState<FootnoteRender | null>(null)
  const noteHost = useRef<HTMLDivElement>(null)
  const [readingAloud, setReadingAloud] = useState(false)
  const ra = useReadAloud(viewRef, work.title, work.id)
  const ruler = useRef<RulerHandle>(null)
  const [speed, setSpeed] = useState(false)
  const [flash, setFlash] = useState(false)
  const turns = useRef(0)
  const [hasGuide, setHasGuide] = useState(false)

  // Until the book has opened, or when its file can't be read, there are no pages to turn.
  const turn = (to: 'next' | 'prev') => {
    const view = viewRef.current
    if (view?.book) void (to === 'next' ? view.goRight() : view.goLeft())
  }

  // On and back in reading order, whichever side that is.
  const onward = (to: 'next' | 'prev') => {
    const view = viewRef.current
    if (view?.book && !panel && !note && !speed) void view[to]()
  }

  const keyListener = useReaderKeys({
    next: () => turn('next'),
    prev: () => turn('prev'),
    contents: () => setPanel((p) => (p === 'toc' ? null : 'toc')),
    search: () => setPanel('search'),
    highlight: () => void highlightSelection(),
    define: () => setPanel((p) => (p === 'define' ? null : 'define')),
    translate: () => setPanel((p) => (p === 'translate' ? null : 'translate')),
    readAloud: () => startReadAloud(),
    ruler: () => setReaderPrefs({ ruler: { ...readerPrefs().ruler, on: !readerPrefs().ruler.on } }),
    rulerUp: readerPrefs().ruler.on ? () => ruler.current?.moveBy(-1) : undefined,
    rulerDown: readerPrefs().ruler.on ? () => ruler.current?.moveBy(1) : undefined,
    fullscreen: () => toggleFullscreen(),
    settings: () => setPanel((p) => (p === 'settings' ? null : 'settings')),
    back: () => (note ? setNote(null) : panel ? setPanel(null) : undefined)
  })
  const turnRef = useRef(turn)
  turnRef.current = turn
  const keyRef = useRef(keyListener)
  keyRef.current = keyListener

  // Others' passages go on the page, and off it, as the switch says.
  useEffect(() => {
    if (!ready) return
    for (const p of othersShown()) void viewRef.current?.deleteAnnotation({ value: p.locator })
    others.current = otherMarks.shown
    for (const p of othersShown()) void viewRef.current?.addAnnotation(othersMark(p))
  }, [ready, otherMarks.shown])

  // The names already in use, offered while typing one.
  useEffect(() => {
    if (panel !== 'notes') return
    void Promise.resolve()
      .then(() => client.topics())
      .then((r) => setTopicNames(r.topics.map((x) => x.name)))
      .catch(() => undefined)
  }, [client, panel, annotations])

  useEffect(() => {
    void loadFonts(client).then(setFonts)
    void readingFeatures(client).then((f) => setHasGuide(!!f?.guide))
  }, [client])

  /** Where the reader is, for the recap: the open section and how far into it, which is exact, and the fraction of the whole book. */
  function guidePlace() {
    const view = viewRef.current
    const at = view?.lastLocation ?? loc
    if (!view || !at) return { fraction: start.fraction }
    const index = at.section?.current
    const starts = view.getSectionFractions?.() ?? []
    const id = index === undefined ? undefined : view.book.sections?.[index]?.id
    if (index === undefined || typeof id !== 'string' || starts[index + 1] === undefined || starts[index + 1] <= starts[index]) return { fraction: at.fraction }
    return { href: id, within: Math.min(1, Math.max(0, (at.fraction - starts[index]) / (starts[index + 1] - starts[index]))), fraction: at.fraction }
  }

  useEffect(() => {
    let cancelled = false
    let view: View | null = null
    ;(async () => {
      const { makeBook } = await import('foliate-js/view.js')
      const blob = await loadFile(client, file)
      if (cancelled || !host.current) return
      view = document.createElement('foliate-view') as View
      view.className = 'foliate'
      host.current.append(view)
      viewRef.current = view
      const book = await makeBook(new File([blob], file.name))
      // Without the words, on a device that has never fetched them and is offline, the book opens as it was written.
      const convert = chinese === 'book' ? null : await loadChinese(chinese).catch(() => null)
      if (cancelled) return
      if (convert && chinese !== 'book') convertBook(book, convert, chinese, bookLanguage)
      // Facing pages need a wide window; on a phone held upright each page has the screen to itself.
      if (book.rendition?.layout === 'pre-paginated' && host.current.clientHeight > host.current.clientWidth) book.rendition.spread = 'none'
      await view.open(book)
      if (cancelled) return
      setFixed(view.isFixedLayout)
      setNarrated(hasNarration(view))
      // The bar for it knows which page each document is.
      openPages.current = []
      setToc(view.book.toc ?? [])
      // Pages of lines that run down go from right to left.
      if (writing === 'down') view.book.dir = 'rtl'
      applySettings(view, settings)
      view.renderer.addEventListener('relocate', (e) => {
        if ((e as CustomEvent<{ reason?: string }>).detail.reason !== 'page' || !movesPages() || pageLook(work.id).turn !== 'fade') return
        host.current?.animate([{ opacity: 0.1 }, { opacity: 1 }], { duration: 260, easing: 'ease-out' })
      })
      view.addEventListener('relocate', (e) => {
        setHint(null)
        const d = (e as CustomEvent<RelocateDetail>).detail
        // A chapter with no pages laid out yet has no place; the reader tells it again once it has.
        if (!Number.isFinite(d.fraction)) return
        setLoc(d)
        jumps.current?.moved()
        saver.update({ fraction: d.fraction, locator: d.cfi, finished: d.fraction >= 0.999 })
        // E-paper screens keep a ghost of earlier pages; a black-then-white flash clears it.
        const every = readerPrefs().eink ? readerPrefs().einkRefreshEvery : 0
        if (every > 0 && ++turns.current % every === 0) {
          setFlash(true)
          setTimeout(() => setFlash(false), 120)
        }
      })
      // Note links open the note in a pop-up instead of jumping away from the page.
      const footnotes = new FootnoteHandler()
      let noteHref = ''
      // The note's view has to be on the page before it can load, so it is shown straight away.
      footnotes.addEventListener('before-render', (e) => {
        const v = (e as CustomEvent<{ view: View }>).detail.view
        if (convert && chinese !== 'book') v.addEventListener('load', (ev) => convertPage((ev as CustomEvent<{ doc: Document }>).detail.doc, convert, chinese, bookLanguage))
        setNote({ view: v, href: noteHref, type: null, hidden: false })
      })
      footnotes.addEventListener('render', (e) => {
        const d = (e as CustomEvent<FootnoteRender>).detail
        d.view.renderer.setAttribute('flow', 'scrolled')
        d.view.renderer.setAttribute('margin', '0px')
        const look = pageLook(work.id)
        d.view.renderer.setStyles?.(bookCss(loadSettings(), themeColors(look), '', look))
      })
      view.addEventListener('link', (e) => {
        noteHref = (e as CustomEvent<{ href: string }>).detail.href
        void footnotes.handle(view!.book, e)?.catch(() => undefined)
      })
      view.addEventListener('draw-annotation', (e) => {
        const { draw, annotation } = (e as CustomEvent<{ draw: (f: unknown, o: unknown) => void; annotation: { color?: string; style?: MarkStyleName } }>).detail
        draw(drawStyle(annotation.style), { color: annotation.color })
      })
      // Overlays are rebuilt each time a section loads, so redraw that section's highlights.
      view.addEventListener('create-overlay', () => {
        for (const p of othersShown()) void view!.addAnnotation(othersMark(p))
        for (const a of drawable(annotationsRef.current)) void view!.addAnnotation(drawnMark(a))
      })
      view.addEventListener('load', (e) => {
        const { doc, index } = (e as CustomEvent<{ doc: Document; index: number }>).detail
        openPages.current = [...openPages.current.filter((p) => p.doc.defaultView), { doc, index }]
        // First, because replacing the words would undo anything already found among them.
        if (convert && chinese !== 'book') convertPage(doc, convert, chinese, bookLanguage)
        // Hyphenation goes by the page's language, which not every book states.
        if (!doc.documentElement.lang && (work.language ?? edition.language)) doc.documentElement.lang = (work.language ?? edition.language)!
        doc.addEventListener('keydown', (ev) => keyRef.current(ev))
        doc.addEventListener('click', (ev) => {
          const found = pictureAt(ev.target)
          if (found) return setPicture(found)
          const frame = doc.defaultView?.frameElement?.getBoundingClientRect()
          const page = host.current?.getBoundingClientRect()
          // Fixed pages are drawn at their own size and then shrunk or stretched.
          const drawn = frame && doc.documentElement.clientWidth ? frame.width / (doc.defaultView!.innerWidth || frame.width) : 1
          const hard = frame && page && !doc.getSelection()?.toString() ? hardWordAt(doc, ev.clientX, ev.clientY) : null
          setHint(hard && { word: hard.word, hint: hard.hint, x: (hard.box.left + hard.box.width / 2) * drawn + frame!.left - page!.left, top: hard.box.top * drawn + frame!.top - page!.top, bottom: hard.box.bottom * drawn + frame!.top - page!.top, width: page!.width })
          if (hard) return
          if (frame && page) tapPage(ev, ev.clientX * drawn + frame.left, ev.clientY * drawn + frame.top, page, view!.book.dir === 'rtl', (to) => turnRef.current(to))
        })
        if (!view!.isFixedLayout) cleanUp(doc, pageLook(work.id).hide)
        controller.current?.attach(doc, index)
        if (pageLook(work.id).starts) paintWordStarts(doc, true)
        markHard(doc)
        doc.addEventListener('selectionchange', () => {
          const sel = doc.getSelection()
          if (!sel || sel.isCollapsed || !sel.rangeCount) return
          const range = sel.getRangeAt(0)
          const text = range.toString().trim()
          if (!text) return
          selectionRange.current = range.cloneRange()
          let locator: string | undefined
          try {
            locator = viewRef.current?.getCFI(index, range)
          } catch {
            locator = undefined
          }
          setSelection({ text: text.slice(0, 500), context: contextOf(range), locator })
        })
        // The ruler follows the pointer over the page too.
        doc.addEventListener('pointermove', (ev) => {
          const frame = doc.defaultView?.frameElement?.getBoundingClientRect()
          if (frame) ruler.current?.moveTo(ev.clientY * (frame.height / (doc.defaultView!.innerHeight || frame.height)) + frame.top)
        })
      })
      // Opened from a search hit: go to that part of the book and show the matches there.
      const back = reopenAt.current?.file === file.id ? reopenAt.current.cfi : null
      if (back) await view.init({ lastLocation: back })
      else if (find?.at) await view.goTo(find.at).catch(() => view!.init({ showTextStart: true }))
      // A place saved by a reader that writes it another way (an e-reader, say) can't be opened here: go by how far through it was.
      else if (start.locator?.startsWith('epubcfi(') && !find) await view.init({ lastLocation: start.locator })
      else if (start.fraction > 0 && !find) await view.goToFraction(start.fraction)
      else await view.init({ showTextStart: true })
      if (cancelled) return
      setReady(true)
      jumps.current = watchJumps(view, setJumped)
      if (find && !back) {
        setPanel('search')
        void runSearch(find.words, !find.at)
      }
      const list = await store.list()
      if (cancelled) return
      setAnnotations(list)
      for (const a of drawable(list)) void view.addAnnotation(drawnMark(a))
    })().catch((e: Error) => !cancelled && setError(e.message))
    return () => {
      cancelled = true
      const cfi = view?.lastLocation?.cfi
      reopenAt.current = cfi ? { file: file.id, cfi } : null
      void saver.flush()
      try {
        view?.close()
      } catch {
        // Left before its first page was drawn: there is nothing to close yet.
      }
      view?.remove()
      viewRef.current = null
      controller.current = null
    }
    // Opening the book again only when the file changes, the way its lines run or its characters: pages are laid out for one or the other.
  }, [file.id, writing, chinese])

  // Read-along: fetch the sync map the first time it's switched on, and place it on the player's timeline.
  const audioFiles = readAlong?.audioHolding.files
  const isOurAudio = !!readAlong && player.session?.holdingId === readAlong.audioHolding.id
  useEffect(() => {
    if (!raOn || !readAlong || !audioFiles || sentences) return
    let cancelled = false
    client.readAlongMap(readAlong.info.id).then(
      (data) => !cancelled && setSentences(placeSentences(data, buildTimeline(audioFiles))),
      (e: Error) => !cancelled && setRaError(e.message)
    )
    return () => {
      cancelled = true
    }
  }, [raOn, readAlong?.info.id])

  function pick(s: TimedSentence) {
    if (!readAlong || !audioFiles) return
    if (player.session?.holdingId !== readAlong.audioHolding.id) player.start(work, readAlong.audioHolding.id, audioFiles, s.t0)
    else {
      player.seek(s.t0)
      if (!player.playing) player.toggle()
    }
  }
  const pickRef = useRef(pick)
  pickRef.current = pick

  // Once the book and the map are both ready, find the sentences in the chapters already open.
  useEffect(() => {
    const view = viewRef.current
    if (!ready || !view || !sentences || controller.current) return
    const c = new ReadAlongController(view, sentences, (s) => pickRef.current(s))
    for (const { doc, index } of view.renderer.getContents()) c.attach(doc, index)
    controller.current = c
    if (readAlong?.autoStart && !autoStarted.current) {
      autoStarted.current = true
      // Coming from the book page: keep listening where the player is, or start at this page.
      if (!isOurAudio) pick(c.firstVisible() ?? sentences[0])
    }
    setNowReading(null)
  }, [ready, sentences])

  // Follow the narration.
  useEffect(() => {
    const c = controller.current
    if (!c || !sentences) return
    c.enabled = raOn
    if (!raOn) {
      c.clear()
      setNowReading(null)
      return
    }
    if (!isOurAudio) return
    const i = sentenceAt(sentences, player.position)
    if (i !== c.currentIndex) {
      void c.show(i)
      setNowReading(sentences[i] ?? null)
    }
  }, [player.position, raOn, isOurAudio, sentences])

  useEffect(() => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings))
    if (viewRef.current?.renderer) applySettings(viewRef.current, settings)
  }, [settings, fonts, prefs.eink, look])

  function markHard(doc: Document) {
    setHint(null)
    void markHardWords(doc, pageLook(work.id).hard, bookLanguage)
  }

  function applySettings(view: View, s: EpubSettings) {
    // Pages made to one size keep their own look.
    if (view.isFixedLayout) return
    // E-ink pages turn without motion and never scroll: partial refreshes smear moving text.
    view.renderer.setAttribute('flow', readerPrefs().eink ? 'paginated' : s.flow)
    const page = pageLook(work.id)
    view.renderer.toggleAttribute('animated', page.turn === 'slide' && movesPages())
    const layout = MARGIN_LAYOUT[page.margins]
    view.renderer.setAttribute('gap', layout.gap)
    view.renderer.setAttribute('margin', layout.margin)
    view.renderer.setAttribute('max-inline-size', layout.inline)
    view.renderer.setAttribute('max-column-count', String(page.columns))
    for (const { doc } of view.renderer.getContents()) cleanUp(doc, page.hide)
    view.renderer.setStyles?.(bookCss(s, themeColors(page), fontFaceCss(fontsRef.current), page) + READALONG_CSS + READALOUD_CSS)
    for (const { doc } of view.renderer.getContents()) {
      paintWordStarts(doc, page.starts)
      markHard(doc)
    }
  }

  function startSpeed() {
    ra.stop()
    setReadingAloud(false)
    setPanel(null)
    setSpeed(true)
  }

  function startReadAloud() {
    setReadingAloud(true)
    if (ra.state === 'stopped') ra.start(selectionRange.current && selection ? selectionRange.current : null)
    else ra.toggle()
  }

  // The note pop-up shows the note's own little view.
  useEffect(() => {
    const host = noteHost.current
    if (!note || !host) return
    host.replaceChildren(note.view)
    return () => {
      note.view.close?.()
      note.view.remove()
    }
  }, [note])

  async function highlightSelection() {
    const view = viewRef.current
    const { mark } = readerPrefs()
    if (!view) return
    try {
      for (const { doc, index } of view.renderer.getContents()) {
        const sel = doc.getSelection()
        if (!sel || sel.isCollapsed || !sel.rangeCount) continue
        const range = sel.getRangeAt(0)
        const cfi = view.getCFI(index, range)
        const a = await store.add({ holdingId: holding.id, locator: cfi, kind: 'highlight', text: range.toString().slice(0, 2000), color: mark.color, data: styleData(mark.style) ?? undefined })
        sel.removeAllRanges()
        setAnnotations((l) => [...l, a])
        await view.addAnnotation(drawnMark({ locator: cfi, color: mark.color, data: styleData(mark.style) }))
        setPanel('notes')
        return
      }
    } catch (e) {
      // Said on the page: a highlight that silently wasn't kept is worse than an error.
      setError((e as Error).message)
    }
  }

  /** Changes how a passage is marked; the next one is marked the same way. */
  const restyling = useRef<Promise<void>>(Promise.resolve())
  function restyle(a: Annotation, look: MarkLook) {
    setReaderPrefs({ mark: look })
    const next = { ...a, color: look.color, data: styleData(look.style) }
    // Shown at once, so a colour picked right after a line starts from that line, and saved in turn.
    setAnnotations((l) => l.map((x) => (x.id === a.id ? next : x)))
    restyling.current = restyling.current.then(async () => {
      try {
        await store.update(a.id, { color: next.color, data: next.data })
        await viewRef.current?.deleteAnnotation({ value: a.locator })
        await viewRef.current?.addAnnotation(drawnMark(next))
      } catch (e) {
        // Not kept, so back to how it was, unless something else has been picked since.
        setAnnotations((l) => l.map((x) => (x === next ? a : x)))
        setError((e as Error).message)
      }
    })
  }

  async function removeAnnotation(a: Annotation) {
    try {
      await store.remove(a.id)
      await viewRef.current?.deleteAnnotation({ value: a.locator })
      setAnnotations((l) => l.filter((x) => x.id !== a.id))
    } catch (e) {
      setError((e as Error).message)
    }
  }

  async function runSearch(words = query, goToFirst = false) {
    const view = viewRef.current
    if (!view || !words.trim()) return
    const found: { cfi: string; text: string }[] = []
    // A new search takes over from one still running, so their results never mix.
    const run = ++searchRun.current
    setResults([])
    for await (const r of view.search({ query: words })) {
      if (r === 'done' || run !== searchRun.current) break
      for (const s of r.subitems ?? []) found.push({ cfi: s.cfi, text: `${s.excerpt.pre}${s.excerpt.match}${s.excerpt.post}` })
      if (goToFirst && found.length && !goneToFirst.current) {
        goneToFirst.current = true
        void view.goTo(found[0].cfi)
      }
      setResults([...found])
    }
  }

  const percent = loc ? Math.round(loc.fraction * 100) : 0
  const timeLeft = useTimeLeft(work.id, holding.id, loc?.fraction)

  return (
    <div className="reader">
      <ReaderChrome workId={work.id} title={work.title} onTurn={onward} place={loc?.cfi} status={loc ? [`${loc.tocItem?.label ?? ''} · ${percent}%`, loc.pageItem?.label && mk('page.printed', { page: loc.pageItem.label }), timeLeft].filter(Boolean).join(' · ') : null}>
        <button onClick={() => setPanel(panel === 'toc' ? null : 'toc')} aria-pressed={panel === 'toc'}>
          {t('reader.contents')}
        </button>
        <button onClick={() => setPanel(panel === 'search' ? null : 'search')} aria-pressed={panel === 'search'}>
          {t('reader.search')}
        </button>
        <button onClick={highlightSelection}>{t('reader.highlight')}</button>
        <button onClick={() => setPanel(panel === 'notes' ? null : 'notes')} aria-pressed={panel === 'notes'}>
          {t('reader.highlights')}
        </button>
        <button onClick={() => setPanel(panel === 'define' ? null : 'define')} aria-pressed={panel === 'define'}>
          {t('reader.define')}
        </button>
        <button onClick={() => setPanel(panel === 'translate' ? null : 'translate')} aria-pressed={panel === 'translate'}>
          {t('reader.translate')}
        </button>
        {narrated && (
          <button
            disabled={!ready}
            aria-pressed={narrating}
            onClick={() => {
              ra.stop()
              setReadingAloud(false)
              setNarrating(!narrating)
            }}
          >
            {rt('narrator.open')}
          </button>
        )}
        <button onClick={startReadAloud} aria-pressed={readingAloud}>
          {t('readaloud.toggle')}
        </button>
        {readAlong && (
          <button onClick={() => setRaOn(!raOn)} aria-pressed={raOn}>
            {t('readalong.toggle')}
          </button>
        )}
        <button onClick={startSpeed} disabled={!ready} aria-pressed={speed}>
          {rt('speed.open')}
        </button>
        <button onClick={() => setReaderPrefs({ ruler: { ...prefs.ruler, on: !prefs.ruler.on } })} aria-pressed={prefs.ruler.on}>
          {t('ruler.toggle')}
        </button>
        {hasGuide && (
          <button onClick={() => setPanel(panel === 'guide' ? null : 'guide')} aria-pressed={panel === 'guide'}>
            {t('guide.title')}
          </button>
        )}
        <button onClick={() => setPanel(panel === 'settings' ? null : 'settings')} aria-pressed={panel === 'settings'}>
          {t('reader.settings')}
        </button>
      </ReaderChrome>
      {narrating && viewRef.current && <NarratorBar view={viewRef.current} pages={openPages.current} onClose={() => setNarrating(false)} />}
      {readingAloud && <ReadAloudBar ra={ra} onClose={() => setReadingAloud(false)} />}
      {error && <p className="error">{t('error.generic', { message: error })}</p>}
      {readAlong && raOn && (
        <div className="readalong-bar" role="region" aria-label={t('readalong.region')}>
          <button
            className="primary"
            disabled={!sentences}
            onClick={() => {
              if (isOurAudio) player.toggle()
              else if (sentences && controller.current) pick(controller.current.firstVisible() ?? sentences[0])
            }}
          >
            {isOurAudio && player.playing ? t('player.pause') : t('player.play')}
          </button>
          <button
            disabled={!sentences}
            onClick={() => {
              const s = controller.current?.firstVisible()
              if (s) pick(s)
            }}
          >
            {t('readalong.fromHere')}
          </button>
          <span className="readalong-now" aria-live="off">
            {raError
              ? t('error.generic', { message: raError })
              : !sentences
                ? t('readalong.loading')
                : nowReading
                  ? nowReading.text
                  : t('readalong.hint')}
          </span>
          {readAlong.info.state === 'stale' && <span className="muted">{t('readalong.staleNote')}</span>}
        </div>
      )}
      <div className="reader-body">
        <button className="page-turn prev" onClick={() => turn('prev')} aria-label={t('reader.prev')} />
        {/* The margins around the book take the page colour too. */}
        <div className="reader-stage" style={stage}>
          {/* The chapter is a document of its own and tells of its own taps; these are the ones in the margins. */}
          <div className="reader-host" ref={host} onClick={(e) => tapPage(e.nativeEvent, e.clientX, e.clientY, e.currentTarget.getBoundingClientRect(), viewRef.current?.book.dir === 'rtl', turn)} />
          {prefs.ruler.on && <ReadingRuler ref={ruler} lines={prefs.ruler.lines} dim={prefs.ruler.dim} />}
          {hint && (
            <HardHint
              hint={hint}
              onMore={() => {
                setSelection({ text: hint.word, context: '' })
                setHint(null)
                setPanel('define')
              }}
            />
          )}
          {jumped && (
            <button className="jump-back" onClick={() => void jumps.current?.back()}>
              {rt('jump.back', { percent: Math.round(jumped.fraction * 100) })}
            </button>
          )}
          {picture && <PictureZoom picture={picture} onClose={() => setPicture(null)} />}
          {speed && viewRef.current && <SpeedReader view={viewRef.current} onClose={() => setSpeed(false)} />}
          {flash && <div className="eink-flash" aria-hidden="true" />}
          {note && (
            <div className="footnote" role="dialog" aria-label={t('reader.footnote')}>
              <div className="footnote-body" ref={noteHost} />
              <div className="row">
                <button
                  onClick={() => {
                    const target = note.href
                    setNote(null)
                    void viewRef.current?.goTo(target)
                  }}
                >
                  {t('reader.footnoteGo')}
                </button>
                <button onClick={() => setNote(null)}>{t('reader.close')}</button>
              </div>
            </div>
          )}
        </div>
        <button className="page-turn next" onClick={() => turn('next')} aria-label={t('reader.next')} />
        {panel && (
          <aside className="reader-panel" aria-label={panelName(panel)}>
            {/* These two write their own. */}
            {panel !== 'guide' && panel !== 'pictures' && <h2>{panelName(panel)}</h2>}
            {panel === 'toc' && (
              <>
                {ready && hasPictureFiles(viewRef.current) && (
                  <button className="pictures-link" onClick={() => setPanel('pictures')}>
                    {rt('pics.title')}
                  </button>
                )}
                <PageJump pages={viewRef.current?.book?.pageList ?? []} go={(h) => void viewRef.current?.goTo(h).then(() => setPanel(null))} />
                <TocList items={toc} go={(h) => void viewRef.current?.goTo(h).then(() => setPanel(null))} />
              </>
            )}
            {panel === 'pictures' && viewRef.current && (
              <>
                <button className="pictures-link" onClick={() => setPanel('toc')}>
                  {rt('pics.back')}
                </button>
                <h2>{rt('pics.title')}</h2>
                <Pictures view={viewRef.current} onGone={() => setPanel(null)} />
              </>
            )}
            {panel === 'search' && (
              <>
                <form
                  className="row"
                  onSubmit={(e) => {
                    e.preventDefault()
                    void runSearch(query)
                  }}
                >
                  <input type="search" aria-label={t('reader.search')} value={query} onChange={(e) => setQuery(e.target.value)} />
                  <button>{t('reader.searchGo')}</button>
                </form>
                {results && results.length === 0 && <p className="muted">{t('reader.noResults')}</p>}
                <ul className="plain">
                  {results?.map((r, i) => (
                    <li key={i}>
                      <button className="link" onClick={() => void viewRef.current?.goTo(r.cfi)}>
                        {r.text}
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {panel === 'notes' && (
              <>
                {store.isLocal && <p className="muted">{t('reader.local')}</p>}
                <p className="muted">{mk('next')}</p>
                <MarkStyle {...prefs.mark} onChange={(mark) => setReaderPrefs({ mark })} />
                <ul className="plain">
                  {annotations.map((a) => (
                    <li key={a.id} className="note">
                      <button className="link" onClick={() => void viewRef.current?.goTo(a.locator)}>
                        {a.text}
                      </button>
                      {drawable([a]).length > 0 && a.kind === 'highlight' && <MarkStyle color={a.color ?? MARK_COLORS[0]} style={styleOf(a)} onChange={(look) => restyle(a, look)} />}
                      <textarea
                        aria-label={t('reader.notePrompt')}
                        defaultValue={a.note ?? ''}
                        onBlur={(e) => {
                          if (e.target.value !== (a.note ?? '')) void store.update(a.id, { note: e.target.value })
                        }}
                      />
                      {!store.isLocal && (
                        <TopicEditor
                          topics={a.topics ?? []}
                          all={topicNames}
                          onSave={async (next) => {
                            const saved = (await client.setTopics(a.id, next)).topics
                            setAnnotations((l) => l.map((x) => (x.id === a.id ? { ...x, topics: saved } : x)))
                            return saved
                          }}
                        />
                      )}
                      {a.text && <ShareHighlight quote={{ text: a.text, title: work.title, author: authorsOf(work), workId: work.id }} />}
                      <button onClick={() => void removeAnnotation(a)}>{t('reader.delete')}</button>
                    </li>
                  ))}
                </ul>
                {!store.isLocal && <OthersMarks found={otherMarks.found} onGo={(at) => void viewRef.current?.goTo(at)} />}
              </>
            )}
            {panel === 'settings' && (
              <>
                {fixed && <p className="muted">{rt('fixed.note')}</p>}
                <EpubSettingsForm value={settings} onChange={setSettings} fonts={fonts} />
                <PageLookSettings workId={work.id} />
              </>
            )}
            {panel === 'guide' && <GuidePanel source={{ fileId: file.id, place: guidePlace }} placeKey={String(loc?.section?.current ?? '')} />}
            {(panel === 'define' || panel === 'translate') && <LookupPanel mode={panel} selection={selection} language={work.language ?? edition.language ?? null} workId={work.id} page={fixed ? undefined : (loc?.range ?? null)} />}
          </aside>
        )}
      </div>
    </div>
  )
}

const authorsOf = (work: ReaderProps['work']) =>
  work.contributors
    .filter((c) => c.role === 'author' || c.role === 'writer')
    .map((c) => c.name)
    .join(', ')

function TocList({ items, go }: { items: TocItem[]; go: (href: string) => void }) {
  return (
    <ul className="plain toc">
      {items.map((i, n) => (
        <li key={n}>
          <button className="link" onClick={() => go(i.href)}>
            {i.label}
          </button>
          {i.subitems?.length ? <TocList items={i.subitems} go={go} /> : null}
        </li>
      ))}
    </ul>
  )
}

export function EpubSettingsForm({ value, onChange, fonts = [] }: { value: EpubSettings; onChange: (s: EpubSettings) => void; fonts?: { family: string }[] }) {
  const prefs = useReaderPrefs()
  return (
    <div className="settings">
      <fieldset>
        <legend>{t('reader.layout')}</legend>
        {(['paginated', 'scrolled'] as const).map((f) => (
          <label key={f}>
            <input type="radio" name="flow" checked={value.flow === f} onChange={() => onChange({ ...value, flow: f })} />
            {t(f === 'paginated' ? 'reader.paginated' : 'reader.scrolled')}
          </label>
        ))}
      </fieldset>
      <label>
        {t('reader.fontSize')}
        <input type="range" min={70} max={200} step={5} value={value.fontSize} onChange={(e) => onChange({ ...value, fontSize: Number(e.target.value) })} />
      </label>
      <label>
        {t('reader.lineHeight')}
        <input type="range" min={1} max={2.2} step={0.1} value={value.lineHeight} onChange={(e) => onChange({ ...value, lineHeight: Number(e.target.value) })} />
      </label>
      <label>
        {t('reader.font')}
        <select value={value.font} onChange={(e) => onChange({ ...value, font: e.target.value })}>
          <option value="publisher">{t('reader.fontPublisher')}</option>
          <option value="serif">{t('reader.fontSerif')}</option>
          <option value="sans-serif">{t('reader.fontSans')}</option>
          <option value="monospace">{t('reader.fontMono')}</option>
          <option value={DYSLEXIA_FONT}>{t('reader.fontDyslexia')}</option>
          {fonts.filter((f) => f.family !== DYSLEXIA_FONT).map((f) => (
            <option key={f.family} value={f.family}>
              {f.family}
            </option>
          ))}
        </select>
      </label>
      <p className="muted small">
        <a href={href.page('preferences')}>{t('reader.moreSettings')}</a>
      </p>
      <label>
        <input type="checkbox" checked={prefs.eink} onChange={(e) => setReaderPrefs({ eink: e.target.checked })} /> {t('prefs.eink')}
      </label>
    </div>
  )
}
