import type { Annotation } from '@biblionox/api-client'
import { Overlayer } from 'foliate-js/overlayer.js'
import type { RelocateDetail, TocItem, View } from 'foliate-js/view.js'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useApp } from '../context'
import { t } from '../i18n'
import { AnnotationStore } from '../lib/annotations'
import { loadFile } from '../lib/offline'
import { progressSaver } from '../lib/progress'
import { usePlayer } from '../player/Player'
import { buildTimeline } from '../player/timeline'
import { READALONG_CSS, ReadAlongController } from '../readalong/controller'
import { placeSentences, sentenceAt, type TimedSentence } from '../readalong/timing'
import { ReaderChrome } from './ReaderChrome'
import type { ReaderProps } from './ReaderPage'

export interface EpubSettings {
  flow: 'paginated' | 'scrolled'
  fontSize: number
  lineHeight: number
  font: 'serif' | 'sans-serif' | 'publisher'
}

const SETTINGS_KEY = 'biblionox.epub'
const DEFAULTS: EpubSettings = { flow: 'paginated', fontSize: 100, lineHeight: 1.5, font: 'publisher' }
const HIGHLIGHT = '#f5c542'

export function loadSettings(): EpubSettings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') }
  } catch {
    return DEFAULTS
  }
}

/** CSS injected into each book page, so text follows the app theme and the reader's settings. */
export function bookCss(s: EpubSettings, colors: { bg: string; text: string; accent: string }): string {
  const font = s.font === 'publisher' ? '' : `font-family: ${s.font} !important;`
  return `
    html { color-scheme: light dark; }
    html, body { background: ${colors.bg} !important; color: ${colors.text} !important; }
    body { font-size: ${s.fontSize}% !important; ${font} }
    p, li, blockquote, dd { line-height: ${s.lineHeight} !important; ${font} }
    a:any-link { color: ${colors.accent} !important; }
    img, svg { max-width: 100%; }
  `
}

function themeColors() {
  const cs = getComputedStyle(document.documentElement)
  const v = (n: string, d: string) => cs.getPropertyValue(n).trim() || d
  return { bg: v('--bg', '#fff'), text: v('--text', '#000'), accent: v('--accent', '#36c') }
}

type Panel = null | 'toc' | 'search' | 'notes' | 'settings'

export default function EpubReader({ work, holding, file, start, readAlong, find }: ReaderProps) {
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
  const [loc, setLoc] = useState<RelocateDetail | null>(null)
  const [toc, setToc] = useState<TocItem[]>([])
  const [panel, setPanel] = useState<Panel>(null)
  const [error, setError] = useState<string | null>(null)
  const [annotations, setAnnotations] = useState<Annotation[]>([])
  const [results, setResults] = useState<{ cfi: string; text: string }[] | null>(null)
  const [query, setQuery] = useState(find?.words ?? '')
  const store = useMemo(() => new AnnotationStore(client, work.id), [client, work.id])
  const saver = useMemo(() => progressSaver(client, holding.id), [client, holding.id])
  const annotationsRef = useRef<Annotation[]>([])
  const goneToFirst = useRef(false)
  annotationsRef.current = annotations

  useEffect(() => {
    let cancelled = false
    let view: View | null = null
    ;(async () => {
      await import('foliate-js/view.js')
      const blob = await loadFile(client, file)
      if (cancelled || !host.current) return
      view = document.createElement('foliate-view') as View
      view.className = 'foliate'
      host.current.append(view)
      viewRef.current = view
      await view.open(new File([blob], file.name))
      setToc(view.book.toc ?? [])
      applySettings(view, settings)
      view.addEventListener('relocate', (e) => {
        const d = (e as CustomEvent<RelocateDetail>).detail
        setLoc(d)
        saver.update({ fraction: d.fraction, locator: d.cfi, finished: d.fraction >= 0.999 })
      })
      view.addEventListener('draw-annotation', (e) => {
        const { draw, annotation } = (e as CustomEvent<{ draw: (f: unknown, o: unknown) => void; annotation: { color?: string } }>).detail
        draw(Overlayer.highlight, { color: annotation.color ?? HIGHLIGHT })
      })
      // Overlays are rebuilt each time a section loads, so redraw that section's highlights.
      view.addEventListener('create-overlay', () => {
        for (const a of annotationsRef.current) void view!.addAnnotation({ value: a.locator, color: a.color ?? HIGHLIGHT })
      })
      view.addEventListener('load', (e) => {
        const { doc, index } = (e as CustomEvent<{ doc: Document; index: number }>).detail
        doc.addEventListener('keydown', onKey)
        controller.current?.attach(doc, index)
      })
      // Opened from a search hit: go to that part of the book and show the matches there.
      if (find?.at) await view.goTo(find.at).catch(() => view!.init({ showTextStart: true }))
      else if (start.locator && !find) await view.init({ lastLocation: start.locator })
      else if (start.fraction > 0 && !find) await view.goToFraction(start.fraction)
      else await view.init({ showTextStart: true })
      if (cancelled) return
      setReady(true)
      if (find) {
        setPanel('search')
        void runSearch(find.words, !find.at)
      }
      const list = await store.list()
      if (cancelled) return
      setAnnotations(list)
      for (const a of list) void view.addAnnotation({ value: a.locator, color: a.color ?? HIGHLIGHT })
    })().catch((e: Error) => !cancelled && setError(e.message))
    function onKey(e: KeyboardEvent) {
      if (e.key === 'ArrowLeft') void viewRef.current?.goLeft()
      else if (e.key === 'ArrowRight') void viewRef.current?.goRight()
    }
    document.addEventListener('keydown', onKey)
    return () => {
      cancelled = true
      document.removeEventListener('keydown', onKey)
      void saver.flush()
      view?.close()
      view?.remove()
      viewRef.current = null
      controller.current = null
    }
    // Opening the book again only when the file changes.
  }, [file.id])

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
  }, [settings])

  function applySettings(view: View, s: EpubSettings) {
    view.renderer.setAttribute('flow', s.flow)
    view.renderer.setAttribute('gap', '6%')
    view.renderer.setAttribute('max-inline-size', '720px')
    view.renderer.setStyles(bookCss(s, themeColors()) + READALONG_CSS)
  }

  async function highlightSelection() {
    const view = viewRef.current
    if (!view) return
    for (const { doc, index } of view.renderer.getContents()) {
      const sel = doc.getSelection()
      if (!sel || sel.isCollapsed || !sel.rangeCount) continue
      const range = sel.getRangeAt(0)
      const cfi = view.getCFI(index, range)
      const a = await store.add({ holdingId: holding.id, locator: cfi, kind: 'highlight', text: range.toString().slice(0, 2000), color: HIGHLIGHT })
      sel.removeAllRanges()
      setAnnotations((l) => [...l, a])
      await view.addAnnotation({ value: cfi, color: HIGHLIGHT })
      setPanel('notes')
      return
    }
  }

  async function removeAnnotation(a: Annotation) {
    await store.remove(a.id)
    await viewRef.current?.deleteAnnotation({ value: a.locator })
    setAnnotations((l) => l.filter((x) => x.id !== a.id))
  }

  async function runSearch(words = query, goToFirst = false) {
    const view = viewRef.current
    if (!view || !words.trim()) return
    const found: { cfi: string; text: string }[] = []
    setResults([])
    for await (const r of view.search({ query: words })) {
      if (r === 'done') break
      for (const s of r.subitems ?? []) found.push({ cfi: s.cfi, text: `${s.excerpt.pre}${s.excerpt.match}${s.excerpt.post}` })
      if (goToFirst && found.length && !goneToFirst.current) {
        goneToFirst.current = true
        void view.goTo(found[0].cfi)
      }
      setResults([...found])
    }
  }

  const percent = loc ? Math.round(loc.fraction * 100) : 0

  return (
    <div className="reader">
      <ReaderChrome workId={work.id} title={work.title} status={loc ? `${loc.tocItem?.label ?? ''} · ${percent}%` : null}>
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
        <button onClick={() => setPanel(panel === 'settings' ? null : 'settings')} aria-pressed={panel === 'settings'}>
          {t('reader.settings')}
        </button>
        {readAlong && (
          <button onClick={() => setRaOn(!raOn)} aria-pressed={raOn}>
            {t('readalong.toggle')}
          </button>
        )}
      </ReaderChrome>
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
        <button className="page-turn prev" onClick={() => void viewRef.current?.goLeft()} aria-label={t('reader.prev')} />
        <div className="reader-host" ref={host} />
        <button className="page-turn next" onClick={() => void viewRef.current?.goRight()} aria-label={t('reader.next')} />
        {panel && (
          <aside className="reader-panel">
            {panel === 'toc' && <TocList items={toc} go={(h) => void viewRef.current?.goTo(h).then(() => setPanel(null))} />}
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
                <ul className="plain">
                  {annotations.map((a) => (
                    <li key={a.id} className="note">
                      <button className="link" onClick={() => void viewRef.current?.goTo(a.locator)}>
                        {a.text}
                      </button>
                      <textarea
                        aria-label={t('reader.notePrompt')}
                        defaultValue={a.note ?? ''}
                        onBlur={(e) => {
                          if (e.target.value !== (a.note ?? '')) void store.update(a.id, { note: e.target.value })
                        }}
                      />
                      <button onClick={() => void removeAnnotation(a)}>{t('reader.delete')}</button>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {panel === 'settings' && <EpubSettingsForm value={settings} onChange={setSettings} />}
          </aside>
        )}
      </div>
    </div>
  )
}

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

export function EpubSettingsForm({ value, onChange }: { value: EpubSettings; onChange: (s: EpubSettings) => void }) {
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
        <select value={value.font} onChange={(e) => onChange({ ...value, font: e.target.value as EpubSettings['font'] })}>
          <option value="publisher">{t('reader.fontPublisher')}</option>
          <option value="serif">{t('reader.fontSerif')}</option>
          <option value="sans-serif">{t('reader.fontSans')}</option>
        </select>
      </label>
    </div>
  )
}
