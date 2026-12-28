import { useState } from 'react'
import { rt } from '../lib/readingText'
import { api } from './api'
import { Scanner } from './Scanner'
import { Notice, useAction } from './ui'
import './stocktake.css'

interface Copy {
  id: string
  title: string
  room: string | null
  shelf: string | null
}
interface Result {
  found: Copy[]
  missing: Copy[]
  misplaced: Copy[]
  lent: Copy[]
  unknown: string[]
}

/** Checks one shelf: scan what is on it, then see what is missing or belongs elsewhere. */
export function Stocktake({ shelfId, onChanged }: { shelfId: string; onChanged: () => void }) {
  // Kept for this tab, so leaving the page halfway along a shelf loses nothing.
  const key = `biblionox.stocktake.${shelfId}`
  const [codes, setCodes] = useState<string[]>(() => {
    try {
      return JSON.parse(sessionStorage.getItem(key) ?? '[]') as string[]
    } catch {
      return []
    }
  })
  const [result, setResult] = useState<Result | null>(null)
  const action = useAction()
  const keep = (next: string[]) => {
    setCodes(next)
    sessionStorage.setItem(key, JSON.stringify(next))
  }
  const compare = async (list: string[]) => setResult(await api<Result>('/physical/stocktake', 'POST', { shelfId, codes: list }))
  const place = (c: Copy) => [c.room, c.shelf].filter(Boolean).join(' · ')

  return (
    <div className="stocktake">
      <Scanner continuous onCode={(code) => (keep([...codes, code]), setResult(null))} />
      <p role="status">{rt('check.scanned', { count: codes.length })}</p>
      <div className="actions">
        <button type="button" className="tools-primary" disabled={action.busy || !codes.length} onClick={() => action.run(() => compare(codes))}>
          {rt('check.compare')}
        </button>
        <button type="button" disabled={!codes.length} onClick={() => (keep([]), setResult(null))}>
          {rt('check.again')}
        </button>
      </div>
      <Notice message={action.message} />
      {result && (
        <>
          {!result.missing.length && !result.misplaced.length && !result.unknown.length && <p>{rt('check.allThere')}</p>}
          {result.missing.length > 0 && (
            <section>
              <h3>{rt('check.missing')}</h3>
              <ul className="tools-list">
                {result.missing.map((c) => (
                  <li key={c.id}>
                    <span>{c.title}</span>{' '}
                    <button
                      type="button"
                      aria-label={rt('check.here', { title: c.title })}
                      disabled={action.busy}
                      onClick={() =>
                        action.run(async () => {
                          const next = [...codes, `/copy/${c.id}`]
                          keep(next)
                          await compare(next)
                        })
                      }
                    >
                      {rt('check.hereShort')}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {result.misplaced.length > 0 && (
            <section>
              <h3>{rt('check.misplaced')}</h3>
              <ul className="tools-list">
                {result.misplaced.map((c) => (
                  <li key={c.id}>
                    <span>{c.title}</span> <span className="tools-muted">{place(c)}</span>{' '}
                    <button
                      type="button"
                      aria-label={rt('check.move', { title: c.title })}
                      disabled={action.busy}
                      onClick={() =>
                        action.run(async () => {
                          await api(`/physical/copies/${c.id}`, 'PATCH', { shelfId })
                          onChanged()
                          await compare(codes)
                        })
                      }
                    >
                      {rt('check.moveShort')}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {result.unknown.length > 0 && (
            <section>
              <h3>{rt('check.unknown')}</h3>
              <p>{result.unknown.join(', ')}</p>
            </section>
          )}
          {(['lent', 'found'] as const).map((part) =>
            result[part].length ? (
              <details key={part}>
                <summary>
                  {rt(`check.${part}`)} ({result[part].length})
                </summary>
                <p>{result[part].map((c) => c.title).join(', ')}</p>
              </details>
            ) : null
          )}
        </>
      )}
    </div>
  )
}
