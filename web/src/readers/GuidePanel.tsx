import type { BookGuideInfo, GuideEntryInfo, GuidePlace } from '@biblionox/api-client'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useApp } from '../context'
import { t, type StringKey } from '../i18n'

const KINDS: { kind: GuideEntryInfo['kind']; label: StringKey }[] = [
  { kind: 'character', label: 'guide.characters' },
  { kind: 'place', label: 'guide.places' },
  { kind: 'group', label: 'guide.groups' },
  { kind: 'term', label: 'guide.terms' }
]

/**
 * The story so far and the guide to the book's characters, places and terms. The server only
 * ever answers with what lies before `place`, so nothing here can give away what comes next.
 * Writing starts when the reader asks for it; after that it keeps up as they read.
 */
export function GuidePanel({ fileId, place, placeKey }: { fileId: string; place: () => GuidePlace; placeKey: string }) {
  const { client } = useApp()
  const [guide, setGuide] = useState<BookGuideInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<'recap' | 'guide'>('recap')
  const [filter, setFilter] = useState('')
  const placeRef = useRef(place)
  placeRef.current = place
  // Once the reader has asked for this book's guide, it is kept up to date without asking again.
  const started = useRef(false)

  const write = () => {
    started.current = true
    setError(null)
    client.writeBookGuide(fileId, placeRef.current()).then(setGuide, (e: Error) => setError(e.message))
  }

  useEffect(() => {
    let current = true
    client.bookGuide(fileId, placeRef.current()).then(
      (g) => {
        if (!current) return
        setGuide(g)
        if (g.state && g.state !== 'none') started.current = true
        if (g.state === 'behind') write()
      },
      (e: Error) => current && setError(e.message)
    )
    return () => {
      current = false
    }
  }, [client, fileId, placeKey])

  // While it is being written, look again every few seconds.
  useEffect(() => {
    if (guide?.state !== 'working') return
    const timer = setInterval(() => {
      client.bookGuide(fileId, placeRef.current()).then(
        (g) => {
          setGuide(g)
          // The reader moved on while it was writing.
          if (g.state === 'behind' && started.current) write()
        },
        () => undefined
      )
    }, 4000)
    return () => clearInterval(timer)
  }, [client, fileId, guide?.state])

  const entries = useMemo(() => {
    const words = filter.trim().toLowerCase()
    const list = guide?.entries ?? []
    return words ? list.filter((e) => [e.name, ...e.aliases].some((n) => n.toLowerCase().includes(words))) : list
  }, [guide?.entries, filter])

  if (error && !guide) return <p className="error">{t('error.generic', { message: error })}</p>
  if (!guide) return <p aria-busy="true">{t('guide.loading')}</p>
  if (!guide.configured) return <p className="muted">{t('guide.notSetUp')}</p>
  if (!guide.available) return <p className="muted">{t('guide.noText')}</p>

  const percent = guide.covers ? Math.round(guide.covers.fraction * 100) : 0
  return (
    <div className="guide">
      <h2 className="guide-title">{t('guide.title')}</h2>
      {error && <p className="error">{t('error.generic', { message: error })}</p>}
      {guide.state === 'none' && (
        <>
          <p>{t('guide.intro')}</p>
          <p className="muted small">{t('guide.privacy')}</p>
          <button className="primary" onClick={write}>
            {t('guide.start')}
          </button>
        </>
      )}
      {guide.state === 'early' && <p className="muted">{t('guide.early')}</p>}
      {guide.state === 'working' && (
        <p aria-busy="true" role="status">
          {t('guide.working', { count: guide.waiting ?? 0 })}
        </p>
      )}
      {guide.state === 'failed' && (
        <>
          <p className="error">{t('guide.failed', { message: guide.error ?? '' })}</p>
          <button onClick={write}>{t('guide.retry')}</button>
        </>
      )}
      {guide.recap && (
        <>
          <p className="muted small">
            {guide.covers?.chapter ? t('guide.coversChapter', { chapter: guide.covers.chapter, percent }) : t('guide.covers', { percent })} {t('guide.noSpoilers')}
          </p>
          <div className="row" role="tablist" aria-label={t('guide.title')}>
            <button role="tab" aria-selected={tab === 'recap'} onClick={() => setTab('recap')}>
              {t('guide.recap')}
            </button>
            <button role="tab" aria-selected={tab === 'guide'} onClick={() => setTab('guide')}>
              {t('guide.who')}
            </button>
          </div>
          {tab === 'recap' && (
            <div role="tabpanel">
              <p className="pre">{guide.recap.story}</p>
              <h3>{t('guide.recent')}</h3>
              <ul className="plain guide-recent">
                {guide.recap.recent.map((r, i) => (
                  <li key={i}>
                    {r.chapter && <span className="muted small">{r.chapter}</span>}
                    <p>{r.summary}</p>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {tab === 'guide' && (
            <div role="tabpanel">
              <input type="search" aria-label={t('guide.find')} placeholder={t('guide.find')} value={filter} onChange={(e) => setFilter(e.target.value)} />
              {entries.length === 0 && <p className="muted">{t('guide.noEntries')}</p>}
              {KINDS.map(({ kind, label }) => {
                const list = entries.filter((e) => e.kind === kind)
                if (!list.length) return null
                return (
                  <section key={kind}>
                    <h3>{t(label)}</h3>
                    {list.map((e) => (
                      <details key={e.name} className="guide-entry">
                        <summary>
                          <strong>{e.name}</strong>
                          <span className="guide-first">{e.notes[0]?.note}</span>
                        </summary>
                        {e.aliases.length > 0 && <p className="muted small">{t('guide.also', { names: e.aliases.join(', ') })}</p>}
                        <ul className="plain">
                          {e.notes.map((n, i) => (
                            <li key={i}>
                              {i === 1 && e.earlierNotes > 0 && <p className="muted small">{t('guide.earlier', { count: e.earlierNotes })}</p>}
                              {n.chapter && <span className="muted small">{n.chapter}</span>}
                              <p>{n.note}</p>
                            </li>
                          ))}
                        </ul>
                      </details>
                    ))}
                  </section>
                )
              })}
            </div>
          )}
        </>
      )}
      <p className="muted small">{t('guide.byAi')}</p>
    </div>
  )
}
