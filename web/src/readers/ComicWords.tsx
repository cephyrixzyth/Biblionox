import { useEffect, useRef, useState } from 'react'
import { useApp } from '../context'
import { currentLocale } from '../i18n'
import { cw } from '../lib/comicWordsText'
import { readerPrefs, setReaderPrefs } from '../lib/prefs'
import { api } from '../tools/api'
import { readingFeatures } from './LookupPanel'
import './comic-words.css'

interface Line {
  text: string
  translation: string
}

const LANGUAGES = ['ar', 'bn', 'ca', 'cs', 'da', 'de', 'el', 'en', 'es', 'et', 'eu', 'fa', 'fi', 'fr', 'gl', 'he', 'hi', 'hr', 'hu', 'id', 'it', 'ja', 'ko', 'lt', 'lv', 'ms', 'nb', 'nl', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sr', 'sv', 'ta', 'th', 'tr', 'uk', 'ur', 'vi', 'zh-Hans', 'zh-Hant']

/** Whether the server can translate the words in pictures: it needs the AI service. */
export function useComicWords(): boolean {
  const { client, user } = useApp()
  const [able, setAble] = useState(false)
  useEffect(() => {
    let here = true
    void readingFeatures(client).then((f) => here && setAble(!!f?.guide && user.role !== 'guest'))
    return () => {
      here = false
    }
  }, [client, user.role])
  return able
}

/** The words on the pages on screen, translated when asked. Pages done this visit stay done. */
export function ComicWords({ fileId, pages, rtl }: { fileId: string; pages: number[]; rtl: boolean }) {
  const [target, setTarget] = useState(() => {
    const wanted = readerPrefs().translateTo ?? currentLocale().split('-')[0]
    return LANGUAGES.includes(wanted) ? wanted : wanted.startsWith('zh') ? 'zh-Hans' : 'en'
  })
  const [done, setDone] = useState<Record<string, Line[]>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const asking = useRef<AbortController | null>(null)
  const names = new Intl.DisplayNames([currentLocale()], { type: 'language' })
  const key = (page: number) => `${target}/${rtl}/${page}`
  const missing = pages.filter((p) => !done[key(p)])
  const where = `${pages.join()}/${target}`

  // Turning the page, or closing the panel, stops asking about the one before.
  useEffect(() => {
    setError(null)
    return () => asking.current?.abort()
  }, [where])

  async function translate() {
    const ask = new AbortController()
    asking.current = ask
    setBusy(true)
    setError(null)
    try {
      for (const page of missing) {
        const { lines } = await api<{ lines: Line[] }>(`/files/${fileId}/pages/${page}/words`, 'POST', { to: target, rtl }, ask.signal)
        setDone((d) => ({ ...d, [key(page)]: lines }))
      }
    } catch (e) {
      if (!ask.signal.aborted) setError((e as Error).message)
    }
    setBusy(false)
  }

  return (
    <aside className="reader-panel comic-words" aria-label={cw('title')}>
      <h2>{cw('title')}</h2>
      <label>
        {cw('into')}{' '}
        <select
          value={target}
          onChange={(e) => {
            setTarget(e.target.value)
            setReaderPrefs({ translateTo: e.target.value })
          }}
        >
          {LANGUAGES.map((code) => (
            <option key={code} value={code}>
              {names.of(code)}
            </option>
          ))}
        </select>
      </label>
      {pages.map((page) => {
        const lines = done[key(page)]
        return (
          lines && (
            <section key={page} aria-label={cw('page', { page: String(page + 1) })}>
              {pages.length > 1 && <h3>{cw('page', { page: String(page + 1) })}</h3>}
              {lines.length ? (
                <ol>
                  {lines.map((l, i) => (
                    <li key={i}>
                      <p lang={target} dir="auto">{l.translation}</p>
                      {l.text && <p className="muted" dir="auto">{l.text}</p>}
                    </li>
                  ))}
                </ol>
              ) : (
                <p>{cw('none')}</p>
              )}
            </section>
          )
        )
      })}
      {missing.length > 0 && (
        <button className="primary" disabled={busy} onClick={() => void translate()}>
          {busy ? cw('busy') : cw('ask')}
        </button>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <p className="muted">{cw('privacy')}</p>
    </aside>
  )
}
