import type { DictionaryEntry, ReadingFeatures } from '@biblionox/api-client'
import { useEffect, useState } from 'react'
import { useApp } from '../context'
import { currentLocale, t } from '../i18n'
import { ev } from '../lib/eveningText'
import { readerPrefs, setReaderPrefs } from '../lib/prefs'
import { rt } from '../lib/readingText'
import { PageTranslation } from './PageTranslation'
import { cleanHtml, htmlText } from '../lib/sanitize'

export interface Selection {
  text: string
  /** The sentence around it, kept with a saved word. */
  context: string
  locator?: string
}

let featureCache: Promise<ReadingFeatures | null> | null = null
/** What the server offers for lookups; asked once per visit. */
export function readingFeatures(client: ReturnType<typeof useApp>['client']) {
  // A failed ask is not kept, so the next look-up asks again.
  featureCache ??= client.readingFeatures().catch(() => ((featureCache = null), null))
  return featureCache
}

/** Wikipedia's search for the words, which opens the article itself when one is called that. */
export const wikipediaUrl = (words: string, language: string | null) => `https://${/^[a-z]{2,3}(?=$|[-_])/i.exec(language ?? '')?.[0].toLowerCase() ?? 'en'}.wikipedia.org/w/index.php?search=${encodeURIComponent(words)}`

/** The sentence a selection sits in. */
export function contextOf(range: Range): string {
  const block = (range.startContainer.parentElement?.closest('p, li, blockquote, dd, td, h1, h2, h3, h4, h5, h6, div') ?? range.startContainer.parentElement)?.textContent ?? ''
  const text = block.replace(/\s+/g, ' ').trim()
  const picked = range.toString().replace(/\s+/g, ' ').trim()
  const at = text.indexOf(picked)
  if (at < 0) return picked
  try {
    const lang = range.startContainer.ownerDocument?.documentElement.lang || 'en'
    for (const s of new Intl.Segmenter(lang, { granularity: 'sentence' }).segment(text)) {
      if (s.index <= at && at < s.index + s.segment.length) return s.segment.trim()
    }
  } catch {
    // No sentence splitting: keep the whole paragraph, shortened.
  }
  return text.slice(0, 400)
}

export function LookupPanel({ mode, selection, language, workId, page }: { mode: 'define' | 'translate'; selection: Selection | null; language: string | null; workId: string; /** The part of the book on the screen, where a whole page can be translated. */ page?: Range | null }) {
  const { client, user } = useApp()
  const [features, setFeatures] = useState<ReadingFeatures | null | undefined>(undefined)
  const [entries, setEntries] = useState<DictionaryEntry[] | null>(null)
  const [online, setOnline] = useState(false)
  const [translation, setTranslation] = useState<string | null>(null)
  const [target, setTarget] = useState(readerPrefs().translateTo ?? currentLocale().split('-')[0])
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [wholePage, setWholePage] = useState(false)
  const word = selection?.text.trim() ?? ''

  useEffect(() => {
    void readingFeatures(client).then(setFeatures)
  }, [client])

  useEffect(() => {
    setEntries(null)
    setTranslation(null)
    setError(null)
    setSaved(false)
    if (!word || (mode === 'translate' && wholePage)) return
    let cancelled = false
    if (mode === 'define') {
      // A dictionary looks up one word; a longer selection is looked up by its first word.
      const first = word.split(/\s+/)[0]
      client.define(first, language).then(
        (r) => {
          if (cancelled) return
          setEntries(r.entries)
          setOnline(r.online)
        },
        (e: Error) => !cancelled && setError(e.message)
      )
    } else if (features?.translate) {
      client.translate(word, target).then(
        (r) => !cancelled && setTranslation(r.text),
        (e: Error) => !cancelled && setError(e.message)
      )
    }
    return () => {
      cancelled = true
    }
  }, [word, mode, target, features?.translate, language, wholePage])

  async function save() {
    const first = entries?.[0]
    const definition = mode === 'translate' ? (translation ?? '') : first ? (first.kind === 'html' ? htmlText(first.definition) : first.definition) : ''
    await client.saveWord({ word: mode === 'define' ? word.split(/\s+/)[0] : word, context: selection?.context, definition, workId, locator: selection?.locator, language: language ?? undefined })
    setSaved(true)
  }

  const into = (
    <label>
      {t('lookup.into')}{' '}
      <select
        value={target}
        onChange={(e) => {
          setTarget(e.target.value)
          setReaderPrefs({ translateTo: e.target.value })
        }}
      >
        {(features?.translate?.languages.length ? features.translate.languages : [{ code: target, name: target }]).map((l) => (
          <option key={l.code} value={l.code}>
            {l.name}
          </option>
        ))}
      </select>
    </label>
  )
  const whole = mode === 'translate' && !!features?.translate && page !== undefined && (
    <label className="inline">
      <input type="checkbox" checked={wholePage} onChange={(e) => setWholePage(e.target.checked)} /> {rt('translate.page')}
    </label>
  )
  if (whole && wholePage)
    return (
      <div className="lookup">
        {whole}
        {into}
        <PageTranslation range={page ?? null} target={target} language={language} />
      </div>
    )
  if (!word)
    return (
      <div className="lookup">
        {whole}
        <p className="muted">{t(mode === 'define' ? 'lookup.selectWord' : 'lookup.selectText')}</p>
      </div>
    )
  return (
    <div className="lookup" aria-live="polite">
      {whole}
      <h2 className="lookup-word">{mode === 'define' ? word.split(/\s+/)[0] : word}</h2>
      {mode === 'define' && !user.kidsMode && word.length <= 100 && (
        <p className="small">
          <a href={wikipediaUrl(word, language)} target="_blank" rel="noreferrer noopener" title={ev('wikipedia.hint')}>
            {ev('wikipedia')}
          </a>
        </p>
      )}
      {error && <p className="error">{t('error.generic', { message: error })}</p>}
      {mode === 'define' && (
        <>
          {entries === null && !error && <p aria-busy="true">{t('lookup.looking')}</p>}
          {entries?.length === 0 && <p className="muted">{features && !features.dictionaries.length && !features.onlineDictionary ? t('lookup.noDictionaries') : t('lookup.notFound')}</p>}
          {entries?.map((e, i) => (
            <section key={i} className="lookup-entry">
              <h3>
                {e.word} <span className="muted">· {e.dictionary}</span>
              </h3>
              {e.kind === 'html' ? <div dangerouslySetInnerHTML={{ __html: cleanHtml(e.definition) }} /> : <p className="pre">{e.definition}</p>}
            </section>
          ))}
          {online && <p className="muted small">{t('lookup.fromWiktionary')}</p>}
        </>
      )}
      {mode === 'translate' && (
        <>
          {features === undefined ? null : !features?.translate ? (
            <p className="muted">{t('lookup.noTranslate')}</p>
          ) : (
            <>
              {into}
              {translation === null && !error ? <p aria-busy="true">{t('lookup.translating')}</p> : <p className="lookup-translation">{translation}</p>}
            </>
          )}
        </>
      )}
      {selection?.context && selection.context !== word && <blockquote className="lookup-context">{selection.context}</blockquote>}
      <button onClick={() => void save().catch((e: Error) => setError(e.message))} disabled={saved || (mode === 'define' && entries === null) || (mode === 'translate' && !translation)}>
        {saved ? t('lookup.saved') : t('lookup.save')}
      </button>
    </div>
  )
}
