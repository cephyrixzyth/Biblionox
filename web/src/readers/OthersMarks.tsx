import type { OthersPassage } from '@biblionox/api-client'
import { useEffect, useState } from 'react'
import { useApp } from '../context'
import { mk } from '../lib/marksText'
import { setReaderPrefs, useReaderPrefs } from '../lib/prefs'

const NONE: OthersPassage[] = []

/** What other people here marked in this copy: all of it for the list, and what is to be drawn on the page. */
export function useOthersMarks(holdingId: string): { found: OthersPassage[]; shown: OthersPassage[] } {
  const { client } = useApp()
  const { othersMarks } = useReaderPrefs()
  const [found, setFound] = useState(NONE)
  useEffect(() => {
    let live = true
    client.othersPassages(holdingId).then(
      (r) => live && setFound(r.passages),
      () => undefined
    )
    return () => {
      live = false
    }
  }, [client, holdingId])
  return { found, shown: othersMarks ? found : NONE }
}

/** The switch for others' passages, and the list while it is on. Nothing when nobody shares any. */
export function OthersMarks({ found, onGo }: { found: OthersPassage[]; onGo: (locator: string) => void }) {
  const { othersMarks: on } = useReaderPrefs()
  if (!found.length) return null
  return (
    <section>
      <label className="checkbox">
        <input type="checkbox" checked={on} onChange={(e) => setReaderPrefs({ othersMarks: e.target.checked })} /> {mk('others.show')}
      </label>
      {on && (
        <ul className="plain">
          {found.map((p) => (
            <li key={p.locator} className="note">
              <button className="link" onClick={() => onGo(p.locator)}>
                {p.text}
              </button>
              <p className="muted">{mk('others.by', { names: p.people.join(', ') })}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
