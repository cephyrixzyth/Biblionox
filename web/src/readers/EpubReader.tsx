import type { Annotation } from '@biblionox/api-client'
import { Overlayer } from 'foliate-js/overlayer.js'
import type { RelocateDetail, TocItem, View } from 'foliate-js/view.js'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useApp } from '../context'
import { t } from '../i18n'
import { AnnotationStore } from '../lib/annotations'
import { loadFile } from '../lib/offline'
import { progressSaver } from '../lib/progress'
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

export default function EpubReader({ work, holding, file, start }: ReaderProps) {
  const { client } = useApp()
  const host = useRef<HTMLDivElement>(null)
  const viewRef = useRef<View | null>(null)
  const [settings, setSettings] = useState(loadSettings)
  const [loc, setLoc] = useState<RelocateDetail | null>(null)
  const [toc, setToc] = useState<TocItem[]>([])
  const [panel, setPanel] = useState<Panel>(null)
  const [error, setError] = useState<string | null>(null)
  const [annotations, setAnnotations] = useState<Annotation[]>([])
  const [results, setResults] = useState<{ cfi: string; text: string }[] | null>(null)
  const [query, setQuery] = useState('')
  const store = useMemo(() => new AnnotationStore(client, work.id), [client, work.id])
  const saver = useMemo(() => progressSaver(client, holding.id), [client, holding.id])
  const annotationsRef = useRef<Annotation[]>([])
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
        const doc = (e as CustomEvent<{ doc: Document }>).detail.doc
        doc.addEventListener('keydown', onKey)
      })
      if (start.locator) await view.init({ lastLocation: start.locator })
      else if (start.fraction > 0) await view.goToFraction(start.fraction)
      else await view.init({ showTextStart: true })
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
    }
    // Opening the book again only when the file changes.
  }, [file.id])

  useEffect(() => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings))
    if (viewRef.current?.renderer) applySettings(viewRef.current, settings)
  }, [settings])

  function applySettings(view: View, s: EpubSettings) {
    view.renderer.setAttribute('flow', s.flow)
    view.renderer.setAttribute('gap', '6%')
    view.renderer.setAttribute('max-inline-size', '720px')
    view.renderer.setStyles(bookCss(s, themeColors()))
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

  async function runSearch() {
    const view = viewRef.current
    if (!view || !query.trim()) return
    const found: { cfi: string; text: string }[] = []
    setResults([])
    for await (const r of view.search({ query })) {
      if (r === 'done') break
      for (const s of r.subitems ?? []) found.push({ cfi: s.cfi, text: `${s.excerpt.pre}${s.excerpt.match}${s.excerpt.post}` })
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
      </ReaderChrome>
      {error && <p className="error">{t('error.generic', { message: error })}</p>}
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
                    void runSearch()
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
