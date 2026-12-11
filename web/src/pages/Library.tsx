import type { LibrarySummary, WorkRules, WorkSummary } from '@biblionox/api-client'
import { useEffect, useState, type FormEvent } from 'react'
import { WorkCard } from '../components/WorkCard'
import { useApp } from '../context'
import { t } from '../i18n'
import { href, navigate } from '../router'
import { RuleFields } from '../shelves/Shelves'

const PAGE = 60

export function Library({ libraryId }: { libraryId?: string }) {
  const { client } = useApp()
  const [libraries, setLibraries] = useState<LibrarySummary[]>([])
  const [q, setQ] = useState('')
  const [filters, setFilters] = useState<WorkRules>({})
  const [works, setWorks] = useState<WorkSummary[]>([])
  const [total, setTotal] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  const [shelfName, setShelfName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const rules: WorkRules = { ...filters, libraryId, q: q || undefined }
  const filtered = Object.values(filters).some((v) => v !== undefined && v !== 'title')

  useEffect(() => {
    client.libraries().then((r) => setLibraries(r.libraries), () => setLibraries([]))
  }, [client])

  useEffect(() => {
    let live = true
    const timer = setTimeout(() => {
      client.works({ ...rules, limit: PAGE }).then(
        (r) => {
          if (!live) return
          setLoadError(null)
          setWorks(r.works)
          setTotal(r.total)
        },
        (e: Error) => live && setLoadError(e.message)
      )
    }, 200)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [client, libraryId, q, JSON.stringify(filters)])

  async function more() {
    try {
      const r = await client.works({ ...rules, limit: PAGE, offset: works.length })
      setWorks((w) => [...w, ...r.works])
    } catch (e) {
      setLoadError((e as Error).message)
    }
  }

  async function saveShelf(e: FormEvent) {
    e.preventDefault()
    setError(null)
    try {
      const shelf = await client.createShelf({ name: shelfName, kind: 'smart', rules })
      navigate(href.shelf(shelf.id))
    } catch (err) {
      setError((err as Error).message)
    }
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
        {total !== null && <span className="muted">{t('library.count', { count: total })}</span>}
      </div>
      <details className="library-filters" open={filtered || undefined}>
        <summary>{t('shelves.filters')}</summary>
        <div className="filters">
          <RuleFields rules={filters} onChange={setFilters} libraries={[]} withSearch={false} />
        </div>
        {(filtered || q) &&
          (saving ? (
            <form className="inline-form" onSubmit={saveShelf}>
              <input required aria-label={t('shelves.saveSmartName')} placeholder={t('shelves.saveSmartName')} maxLength={120} value={shelfName} onChange={(e) => setShelfName(e.target.value)} />
              <button className="primary" type="submit">
                {t('shelves.create')}
              </button>
              <button type="button" onClick={() => setSaving(false)}>
                {t('common.cancel')}
              </button>
            </form>
          ) : (
            <button className="link" onClick={() => setSaving(true)}>
              {t('shelves.saveSmart')}
            </button>
          ))}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </details>
      {loadError && (
        <p className="error" role="alert">
          {t('error.generic', { message: loadError })}
        </p>
      )}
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
