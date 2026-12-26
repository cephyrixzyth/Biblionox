import type { PersonDetail, PersonSummary } from '@biblionox/api-client'
import { useEffect, useState } from 'react'
import { Cover, WorkCard } from '../components/WorkCard'
import { useApp } from '../context'
import { t } from '../i18n'
import { SeriesBooks } from '../library/SeriesBooks'
import { addPage, useShowing } from '../lib/pages'
import { href } from '../router'

const PAGE = 100

/** Series or authors, A to Z, each with its number of books. */
export function PeopleList({ kind }: { kind: 'series' | 'authors' }) {
  const { client } = useApp()
  const [q, setQ] = useState('')
  const [rows, setRows] = useState<PersonSummary[]>([])
  const [total, setTotal] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = (offset: number) => (kind === 'series' ? client.series({ q, offset, limit: PAGE }).then((r) => ({ total: r.total, rows: r.series })) : client.authors({ q, offset, limit: PAGE }).then((r) => ({ total: r.total, rows: r.authors })))

  const asked = `${kind}/${q}`
  const stillShowing = useShowing(asked)

  useEffect(() => {
    let live = true
    const timer = setTimeout(() => {
      load(0).then(
        (r) => {
          if (!live) return
          setError(null)
          setRows(r.rows)
          setTotal(r.total)
        },
        (e: Error) => live && setError(e.message)
      )
    }, 200)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [client, kind, q])

  const label = kind === 'series' ? t('people.searchSeries') : t('people.searchAuthors')
  return (
    <>
      <h1>{kind === 'series' ? t('nav.series') : t('nav.authors')}</h1>
      <div className="toolbar">
        <input type="search" placeholder={label} aria-label={label} value={q} onChange={(e) => setQ(e.target.value)} />
        {total !== null && <span className="muted">{t(kind === 'series' ? 'people.seriesCount' : 'people.authorsCount', { count: total })}</span>}
      </div>
      {error && (
        <p className="error" role="alert">
          {t('error.generic', { message: error })}
        </p>
      )}
      {total === 0 && <p>{q ? t('library.empty') : t(kind === 'series' ? 'people.noSeries' : 'people.noAuthors')}</p>}
      <ul className="people-grid">
        {rows.map((r) => (
          <li key={r.id}>
            <a href={href.person(kind, r.id)}>
              <span className={`stack stack-${Math.max(1, r.covers?.length ?? 0)}`} aria-hidden="true">
                {(r.covers?.length ? r.covers : [r.id]).map((id) => (
                  <Cover key={id} work={{ id, title: r.name }} size="sm" />
                ))}
              </span>
              <span className="card-title">{r.name}</span>
              <span className="card-by">{t('library.count', { count: r.books })}</span>
            </a>
          </li>
        ))}
      </ul>
      {total !== null && rows.length < total && (
        <button className="more" onClick={() => load(rows.length).then((r) => stillShowing(asked) && setRows((old) => addPage(old, r.rows)), (e: Error) => setError(e.message))}>
          {t('library.loadMore')}
        </button>
      )}
    </>
  )
}

/** One series in reading order, or one author's books by title. */
export function Person({ kind, id }: { kind: 'series' | 'authors'; id: string }) {
  const { client } = useApp()
  const [person, setPerson] = useState<PersonDetail | null>(null)
  const [missing, setMissing] = useState(false)
  useEffect(() => {
    setPerson(null)
    ;(kind === 'series' ? client.seriesDetail(id) : client.authorDetail(id)).then(setPerson, () => setMissing(true))
  }, [client, kind, id])
  if (missing) return <p>{t('work.notFound')}</p>
  if (!person) return <p className="muted">{t('common.loading')}</p>
  return (
    <>
      <p className="crumbs">
        <a href={href.page(kind)}>{kind === 'series' ? t('nav.series') : t('nav.authors')}</a>
      </p>
      <h1>{person.name}</h1>
      <p className="muted">{t('library.count', { count: person.works.length })}</p>
      {kind === 'series' && person.progress ? (
        <SeriesBooks key={person.id} series={person} />
      ) : (
        <ul className="grid">
          {person.works.map((w) => (
            <WorkCard key={w.id} work={w} />
          ))}
        </ul>
      )}
    </>
  )
}
