import { useEffect, useState } from 'react'
import { t } from '../i18n'
import { own } from '../lib/ownText'
import { href } from '../router'
import { api } from '../tools/api'
import type { DetailLists, ValueGroup } from './OwnDetails'
import './own.css'

function Groups({ title, groups }: { title: string; groups: ValueGroup[] }) {
  if (!groups.length) return null
  return (
    <section aria-label={title}>
      <h2>{title}</h2>
      {groups.map((g) => (
        <details key={g.value} className="own-group">
          <summary>
            {g.value} <span className="muted">{g.works.length}</span>
          </summary>
          <ul>
            {g.works.map((w) => (
              <li key={w.id}>
                <a href={href.work(w.id)}>{w.title}</a>
              </li>
            ))}
          </ul>
        </details>
      ))}
    </section>
  )
}

/** Books by the statuses, people, tropes and fields a person has given them. */
export function OwnListsPage() {
  const [lists, setLists] = useState<DetailLists | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    api<DetailLists>('/journal/details').then(setLists, (e: Error) => setError(e.message))
  }, [])
  const none = lists && !lists.statuses.length && !lists.sources.length && !lists.tropes.length && !lists.fields.length
  return (
    <>
      <h1>{own('lists')}</h1>
      {error && <p className="error">{t('error.generic', { message: error })}</p>}
      {none && <p className="muted">{own('lists.none')}</p>}
      {lists && (
        <>
          <Groups title={own('status')} groups={lists.statuses} />
          <Groups title={own('source')} groups={lists.sources} />
          <Groups title={own('trope')} groups={lists.tropes} />
          {lists.fields.map((f) => (
            <Groups key={f.name} title={f.name} groups={f.values} />
          ))}
        </>
      )}
    </>
  )
}
