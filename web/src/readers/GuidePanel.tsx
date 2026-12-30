import type { AudioGuidePlace, BookGuideInfo, GuideEntryInfo, GuidePlace } from '@biblionox/api-client'
import { placeOnMap } from '@biblionox/api-client'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useApp } from '../context'
import { t, type StringKey } from '../i18n'
import { rt } from '../lib/readingText'
import { api } from '../tools/api'
import { GuideAsk, GuideQuiz, type GuidePost } from './GuideAsk'
import { GuideMap } from './GuideMap'

const KINDS: { kind: GuideEntryInfo['kind']; label: StringKey }[] = [
  { kind: 'character', label: 'guide.characters' },
  { kind: 'place', label: 'guide.places' },
  { kind: 'group', label: 'guide.groups' },
  { kind: 'term', label: 'guide.terms' }
]

/** What the recap is for: a book file that is open in a reader, or an audiobook that is playing. */
export type GuideSource = { fileId: string; place: () => GuidePlace } | { holdingId: string; place: () => Pick<AudioGuidePlace, 'position'> }

const estimateKey = (holdingId: string) => `biblionox.guide.estimate.${holdingId}`

/**
 * The story so far and the guide to the book's characters, places and terms. The server only
 * ever answers with what lies before the place, so nothing here can give away what comes next.
 * Writing starts when the reader asks for it; after that it keeps up as they read.
 *
 * `placeKey` changes when the reader has moved far enough for the recap to be worth asking for again.
 */
export function GuidePanel({ source, placeKey }: { source: GuideSource; placeKey: string }) {
  const { client } = useApp()
  const holdingId = 'holdingId' in source ? source.holdingId : null
  const id = 'holdingId' in source ? source.holdingId : source.fileId
  // An audiobook with no read-along is placed by estimate only once the listener has said yes to that, for this book.
  const [estimate, setEstimate] = useState(() => !!holdingId && localStorage.getItem(estimateKey(holdingId)) === '1')
  const sourceRef = useRef(source)
  sourceRef.current = source
  const estimateRef = useRef(estimate)
  estimateRef.current = estimate
  const calls = useMemo(() => {
    const at = () => sourceRef.current
    return {
      look: () => {
        const s = at()
        return 'holdingId' in s ? client.audioGuide(s.holdingId, { ...s.place(), estimate: estimateRef.current }) : client.bookGuide(s.fileId, s.place())
      },
      write: () => {
        const s = at()
        return 'holdingId' in s ? client.writeAudioGuide(s.holdingId, { ...s.place(), estimate: estimateRef.current }) : client.writeBookGuide(s.fileId, s.place())
      }
    }
  }, [client])
  /** Sends a question, or asks for a quiz, with the reader's place as it is now. */
  const post = useCallback<GuidePost>((what, body, signal) => {
    const s = sourceRef.current
    const [from, place] = 'holdingId' in s ? [`holdings/${s.holdingId}`, { ...s.place(), estimate: estimateRef.current }] : [`files/${s.fileId}`, s.place()]
    return api(`/${from}/guide/${what}`, 'POST', { ...place, ...body }, signal)
  }, [])
  const [guide, setGuide] = useState<BookGuideInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<'recap' | 'guide' | 'map' | 'ask' | 'quiz'>('recap')
  const [filter, setFilter] = useState('')
  // Once the reader has asked for this book's guide, it is kept up to date without asking again.
  const started = useRef(false)

  const write = () => {
    started.current = true
    setError(null)
    calls.write().then(setGuide, (e: Error) => setError(e.message))
  }

  useEffect(() => {
    let current = true
    calls.look().then(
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
  }, [calls, id, placeKey, estimate])

  // While it is being written, look again every few seconds.
  useEffect(() => {
    if (guide?.state !== 'working') return
    const timer = setInterval(() => {
      calls.look().then(
        (g) => {
          setGuide(g)
          // The reader moved on while it was writing.
          if (g.state === 'behind' && started.current) write()
        },
        () => undefined
      )
    }, 4000)
    return () => clearInterval(timer)
  }, [calls, id, guide?.state])

  const entries = useMemo(() => {
    const words = filter.trim().toLowerCase()
    const list = guide?.entries ?? []
    return words ? list.filter((e) => [e.name, ...e.aliases].some((n) => n.toLowerCase().includes(words))) : list
  }, [guide?.entries, filter])

  if (error && !guide) return <p className="error">{t('error.generic', { message: error })}</p>
  if (!guide) return <p aria-busy="true">{t('guide.loading')}</p>
  if (!guide.configured) return <p className="muted">{t('guide.notSetUp')}</p>
  if (!guide.available && guide.reason === 'estimate' && holdingId) {
    return (
      <div className="guide">
        <h2 className="guide-title">{t('guide.title')}</h2>
        <p>{t('guide.estimateOffer')}</p>
        <button
          onClick={() => {
            localStorage.setItem(estimateKey(holdingId), '1')
            setGuide(null)
            setEstimate(true)
          }}
        >
          {t('guide.estimateUse')}
        </button>
      </div>
    )
  }
  if (!guide.available)
    return (
      <div className="guide">
        <h2 className="guide-title">{t('guide.title')}</h2>
        <p className="muted">{t(holdingId ? 'guide.noTextAudio' : 'guide.noText')}</p>
      </div>
    )

  const percent = guide.covers ? Math.round(guide.covers.fraction * 100) : 0
  return (
    <div className="guide">
      <h2 className="guide-title">{t('guide.title')}</h2>
      {error && <p className="error">{t('error.generic', { message: error })}</p>}
      {guide.state === 'none' && (
        <>
          <p>{t(holdingId ? 'guide.introAudio' : 'guide.intro')}</p>
          <p className="muted small">{t('guide.privacy')}</p>
          <button className="primary" onClick={write}>
            {t('guide.start')}
          </button>
        </>
      )}
      {guide.exact === false && <p className="muted small">{t('guide.estimated')}</p>}
      {guide.state === 'early' && <p className="muted">{t(holdingId ? 'guide.earlyAudio' : 'guide.early')}</p>}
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
            {guide.covers?.chapter ? t('guide.coversChapter', { chapter: guide.covers.chapter, percent }) : t('guide.covers', { percent })} {t(holdingId ? 'guide.noSpoilersAudio' : 'guide.noSpoilers')}
          </p>
          <div className="tabs guide-tabs" role="tablist" aria-label={t('guide.title')}>
            <button role="tab" aria-selected={tab === 'recap'} onClick={() => setTab('recap')}>
              {t('guide.recap')}
            </button>
            <button role="tab" aria-selected={tab === 'guide'} onClick={() => setTab('guide')}>
              {t('guide.who')}
            </button>
            <button role="tab" aria-selected={tab === 'map'} onClick={() => setTab('map')}>
              {rt('map.title')}
            </button>
            <button role="tab" aria-selected={tab === 'ask'} onClick={() => setTab('ask')}>
              {rt('ask.title')}
            </button>
            <button role="tab" aria-selected={tab === 'quiz'} onClick={() => setTab('quiz')}>
              {rt('quiz.title')}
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
          {/* Kept while another tab is open, so nothing asked is lost. */}
          <div role="tabpanel" hidden={tab !== 'ask'}>
            <GuideAsk key={id} post={post} />
          </div>
          <div role="tabpanel" hidden={tab !== 'quiz'}>
            <GuideQuiz key={id} post={post} />
          </div>
          {tab === 'map' && (
            <div role="tabpanel">
              <GuideMap entries={guide.entries ?? []} />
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
                        {kind === 'place' && (
                          <p>
                            <a href={placeOnMap(e.name)} target="_blank" rel="noreferrer" title={rt('map.placeHint')}>
                              {rt('map.place')}
                            </a>
                          </p>
                        )}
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
