import type { PersonDetail, SeriesFamily as Family } from '@biblionox/api-client'
import { useState } from 'react'
import { Cover } from '../components/WorkCard'
import { useApp } from '../context'
import { t } from '../i18n'
import { se } from '../lib/seriesText'
import { href } from '../router'
import { api } from '../tools/api'
import { Notice, useAction } from '../tools/ui'

/** On a series' page: the bigger series it is part of, and the series that are part of it. */
export function SeriesFamily({ series }: { series: PersonDetail }) {
  const { user } = useApp()
  const [family, setFamily] = useState<Family>({ parent: series.parent ?? null, within: series.within ?? [] })
  const [name, setName] = useState(family.parent?.name ?? '')
  const [place, setPlace] = useState(family.parent?.place ?? '')
  const action = useAction()
  const { parent, within } = family
  return (
    <>
      {parent && (
        <p>
          {se('partOf')} <a href={href.person('series', parent.id)}>{parent.name}</a>
          {parent.place && <span className="muted">, {se('place', { n: parent.place })}</span>}
        </p>
      )}
      {within.length > 0 && (
        <section aria-labelledby="series-within">
          <h2 id="series-within">{se('inside')}</h2>
          <ul className="people-grid">
            {within.map((s) => (
              <li key={s.id}>
                <a href={href.person('series', s.id)}>
                  <span className={`stack stack-${Math.max(1, s.covers.length)}`} aria-hidden="true">
                    {(s.covers.length ? s.covers : [s.id]).map((id) => (
                      <Cover key={id} work={{ id, title: s.name }} size="sm" />
                    ))}
                  </span>
                  <span className="card-title">{s.place ? `${s.place}. ${s.name}` : s.name}</span>
                  <span className="card-by">{t('library.count', { count: s.books })}</span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
      {user.role === 'admin' && (
        <details className="series-parent">
          <summary>{se('set')}</summary>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void action.run(async () => setFamily(await api<Family>(`/series/${series.id}/parent`, 'PUT', { name, place })))
            }}
          >
            <label>
              {se('name')}
              <input value={name} maxLength={500} aria-describedby="series-parent-help" onChange={(e) => setName(e.target.value)} />
            </label>
            <label>
              {se('number')}
              <input value={place} maxLength={20} size={6} onChange={(e) => setPlace(e.target.value)} />
            </label>
            <button type="submit" disabled={action.busy}>
              {se('save')}
            </button>
          </form>
          <p id="series-parent-help" className="muted small">
            {se('nameHelp')}
          </p>
          <Notice message={action.message} />
        </details>
      )}
    </>
  )
}
