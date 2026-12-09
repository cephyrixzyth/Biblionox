import type { LibrarySummary, WorkSummary } from '@biblionox/api-client'
import { useEffect, useState } from 'react'
import { WorkCard } from '../components/WorkCard'
import { useApp } from '../context'
import { t } from '../i18n'
import { href, navigate } from '../router'

const PAGE = 60

export function Library({ libraryId }: { libraryId?: string }) {
  const { client } = useApp()
  const [libraries, setLibraries] = useState<LibrarySummary[]>([])
  const [q, setQ] = useState('')
  const [works, setWorks] = useState<WorkSummary[]>([])
  const [total, setTotal] = useState<number | null>(null)

  useEffect(() => {
    client.libraries().then((r) => setLibraries(r.libraries), () => setLibraries([]))
  }, [client])

  useEffect(() => {
    let live = true
    const timer = setTimeout(() => {
      client.works({ libraryId, q, limit: PAGE }).then((r) => {
        if (!live) return
        setWorks(r.works)
        setTotal(r.total)
      })
    }, 200)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [client, libraryId, q])

  async function more() {
    const r = await client.works({ libraryId, q, limit: PAGE, offset: works.length })
    setWorks((w) => [...w, ...r.works])
  }

  return (
    <>
      <h1>{t('nav.library')}</h1>
      <div className="toolbar">
        <input type="search" placeholder={t('library.search')} aria-label={t('library.search')} value={q} onChange={(e) => setQ(e.target.value)} />
        {libraries.length > 1 && (
          <select aria-label={t('nav.library')} value={libraryId ?? ''} onChange={(e) => navigate(href.library(e.target.value || undefined))}>
            <option value="">{t('library.all')}</option>
            {libraries.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        )}
        {total !== null && <span className="muted">{t('library.count', { count: String(total) })}</span>}
      </div>
      {total === 0 && <p>{t('library.empty')}</p>}
      <ul className="grid">
        {works.map((w) => (
          <WorkCard key={w.id} work={w} />
        ))}
      </ul>
      {total !== null && works.length < total && (
        <button className="more" onClick={more}>
          {t('library.loadMore')}
        </button>
      )}
    </>
  )
}
