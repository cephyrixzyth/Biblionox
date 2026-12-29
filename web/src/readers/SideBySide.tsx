import type { WorkDetail, WorkSummary } from '@biblionox/api-client'
import { ArrowLeftRight, X } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { useApp } from '../context'
import { t, type StringKey } from '../i18n'
import { rt } from '../lib/readingText'
import { href, navigate, parseRoute } from '../router'
import { pickFile } from './ReaderPage'
import './side.css'

export interface Copy {
  workId: string
  holdingId: string
}

/** The copies of a book that open in a reader here, with the words to choose one by. */
export function readable(work: WorkDetail): (Copy & { label: string })[] {
  return work.editions.flatMap((e) =>
    e.holdings
      .filter((h) => h.files && pickFile(h.files))
      .map((h) => ({ workId: work.id, holdingId: h.id, label: [t(`format.${e.format}` as StringKey), e.language, pickFile(h.files!)!.file.format.toUpperCase()].filter(Boolean).join(' · ') }))
  )
}

/** One of the two books, in a page of its own so that each keeps its place, tools and keys. */
function Pane({ copy, title }: { copy: Copy; title: string }) {
  return (
    <iframe
      className="side-pane"
      title={title}
      // Browsers won't open a page inside itself; the part after the ? makes it another address.
      src={`${window.location.pathname}?beside${href.read(copy.workId, copy.holdingId)}`}
      onLoad={(e) => {
        const inside = e.currentTarget.contentWindow!
        // Leaving the reader leaves the pair: the rest of the app isn't shown in half a window.
        inside.addEventListener('hashchange', () => {
          if (parseRoute(inside.location.hash).name !== 'read') navigate(inside.location.hash)
        })
      }}
    />
  )
}

function Pick({ first, onPick }: { first: WorkDetail; onPick: (c: Copy) => void }) {
  const { client } = useApp()
  const id = useId()
  const [q, setQ] = useState('')
  const [found, setFound] = useState<WorkSummary[]>([])
  const [chosen, setChosen] = useState<WorkDetail>(first)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    if (!q.trim()) return setFound([])
    const wait = setTimeout(() => client.works({ q: q.trim(), limit: 8 }).then((r) => live && setFound(r.works), (e: Error) => live && setError(e.message)), 250)
    return () => {
      live = false
      clearTimeout(wait)
    }
  }, [client, q])
  const copies = readable(chosen)
  return (
    <section className="side-pick" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>{rt('side.pick')}</h2>
      <label htmlFor={id}>{rt('side.find')}</label>
      <input id={id} type="search" autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)} />
      {found.length > 0 && (
        <ul className="plain">
          {found.map((w) => (
            <li key={w.id}>
              <button className="link" onClick={() => client.work(w.id).then((full) => (setChosen(full), setQ('')), (e: Error) => setError(e.message))}>
                {w.title}
              </button>
            </li>
          ))}
        </ul>
      )}
      <h3>{chosen.title}</h3>
      {copies.length ? (
        <ul className="plain">
          {copies.map((c) => (
            <li key={c.holdingId}>
              <button onClick={() => onPick(c)}>{c.label}</button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">{rt('side.none')}</p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}

/** Two books, or two copies of one, open next to each other. */
export function SideBySide({ first, second }: { first: Copy; second: Copy | null }) {
  const { client } = useApp()
  const [work, setWork] = useState<WorkDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    client.work(first.workId).then((w) => live && setWork(w), (e: Error) => live && setError(e.message))
    return () => {
      live = false
    }
  }, [client, first.workId])
  return (
    <div className="side">
      <header className="side-bar">
        <a className="button" href={href.work(first.workId)}>
          ← {t('reader.back')}
        </a>
        {second && (
          <>
            <button onClick={() => navigate(href.side(second, first))}>
              <ArrowLeftRight size={16} aria-hidden="true" /> {rt('side.swap')}
            </button>
            <button onClick={() => navigate(href.side(first))}>
              <X size={16} aria-hidden="true" /> {rt('side.other')}
            </button>
          </>
        )}
      </header>
      {error && <p className="error">{error}</p>}
      <div className="side-panes">
        <Pane key={first.holdingId} copy={first} title={rt('side.first')} />
        {second ? <Pane key={`${second.holdingId}-2`} copy={second} title={rt('side.second')} /> : work && <Pick first={work} onPick={(c) => navigate(href.side(first, c))} />}
      </div>
    </div>
  )
}
