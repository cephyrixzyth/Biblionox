import { useState } from 'react'
import { Cover } from '../components/WorkCard'
import { t } from '../i18n'
import { href } from '../router'
import { api } from '../tools/api'
import { Notice, useLoad } from '../tools/ui'
import { storedUser } from '../session'

interface Issue {
  id: string
  title: string
  publication: string
  issueDate: string
  volume: string | null
  issueLabel: string | null
}

interface PeriodicalResults {
  publications: { id: string; title: string }[]
  issues: Issue[]
  total: number
}

const PAGE_SIZE = 60

export function Periodicals({ libraryId, name }: { libraryId: string; name: string }) {
  const [seriesId, setSeriesId] = useState('')
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [offset, setOffset] = useState(0)
  const query = new URLSearchParams({ seriesId, q, limit: String(PAGE_SIZE), offset: String(offset) })
  const { data, error } = useLoad(() => api<PeriodicalResults>(`/periodicals/${encodeURIComponent(libraryId)}?${query}`), [libraryId, seriesId, q, offset])
  return (
    <>
      <p className="crumbs">
        <a href={href.library()}>{t('library.all')}</a>
      </p>
      <h1>{name}</h1>
      {['admin', 'user'].includes(storedUser()?.role ?? '') && (
        <p>
          <a href={href.page('wanted')}>{t('periodicals.follow')}</a> <span className="muted">{t('periodicals.followHelp')}</span>
        </p>
      )}
      <form className="toolbar" role="search" onSubmit={(event) => { event.preventDefault(); setOffset(0); setQ(search.trim()) }}>
        <input type="search" placeholder={t('periodicals.search')} aria-label={t('periodicals.search')} value={search} onChange={(event) => setSearch(event.target.value)} />
        <button type="submit">{t('nav.search')}</button>
        <label>
          {t('periodicals.publication')}
          <select value={seriesId} onChange={(event) => { setOffset(0); setSeriesId(event.target.value) }}>
            <option value="">{t('periodicals.all')}</option>
            {data?.publications.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
          </select>
        </label>
      </form>
      {error && <Notice message={{ text: error, error: true }} />}
      <h2>{seriesId ? data?.publications.find((p) => p.id === seriesId)?.title ?? t('periodicals.recent') : t('periodicals.recent')}</h2>
      {!data && !error && <p role="status">{t('common.loading')}</p>}
      {data?.total === 0 && <p>{t('periodicals.empty')}</p>}
      <ul className="grid">
        {data?.issues.map((issue) => (
          <li className="card" key={issue.id}>
            <a href={href.work(issue.id)}>
              <Cover work={issue} />
              <span className="card-title">{issue.title}</span>
              <span className="card-by">{issue.publication}</span>
            </a>
            <span className="muted">
              <time dateTime={issue.issueDate}>{issue.issueDate}</time>
              {issue.volume && <> · {t('periodicals.volume', { volume: issue.volume })}</>}
              {issue.issueLabel && <> · {t('periodicals.issue', { issue: issue.issueLabel })}</>}
            </span>
          </li>
        ))}
      </ul>
      {offset > 0 && <button type="button" onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>{t('periodicals.previous')}</button>}
      {data && offset + PAGE_SIZE < data.total && <button type="button" onClick={() => setOffset(offset + PAGE_SIZE)}>{t('periodicals.next')}</button>}
    </>
  )
}
