import { useEffect, useRef, useState } from 'react'
import { storedUser } from '../session'
import { api } from '../tools/api'
import { Notice, RequireSignIn, useAction, useLoad } from '../tools/ui'
import { FollowFields, type FollowSettings } from './FollowForm'
import { SourcesPanel } from './SourcesPanel'
import { c, day, type ComicsKey } from './strings'
import type { Catalogue, SeriesItem, SourceConn } from './types'
import './comics.css'

interface SeriesDetail {
  series: SeriesItem
  chapters: { key: string; name: string; numberText: string | null; scanlator: string | null; uploadedAt: string | null }[]
  followId: string | null
}

function SeriesView({ source, catalogue, item, onBack }: { source: SourceConn; catalogue: string; item: SeriesItem; onBack: () => void }) {
  const detail = useLoad(() => api<SeriesDetail>(`/comics/sources/${source.id}/series?catalogue=${encodeURIComponent(catalogue)}&key=${encodeURIComponent(item.key)}`), [item.key])
  const [settings, setSettings] = useState<FollowSettings>({ monitor: 'all', libraryId: null, smartChecks: true, groups: {} })
  const [followId, setFollowId] = useState<string | null>(item.followId ?? null)
  const action = useAction()
  const s = detail.data?.series ?? item
  const status = s.status ? c(`series.status.${s.status}` as ComicsKey) : ''
  const member = ['admin', 'user'].includes(storedUser()?.role ?? '')
  useEffect(() => {
    if (detail.data?.followId) setFollowId(detail.data.followId)
  }, [detail.data])
  return (
    <div className="comics-series">
      <button onClick={onBack}>{c('series.back')}</button>
      <div className="comics-series-head">
        {s.coverUrl && <img src={s.coverUrl} alt="" className="comics-cover-large" referrerPolicy="no-referrer" />}
        <div>
          <h2>{s.title}</h2>
          {!!s.authors?.length && <p>{c('browse.by', { names: [...new Set([...(s.authors ?? []), ...(s.artists ?? [])])].join(', ') })}</p>}
          {status && <p className="tools-muted">{status}</p>}
          {!!s.genres?.length && <p className="tools-muted">{s.genres.join(' · ')}</p>}
          {s.description && <p className="comics-description">{s.description}</p>}
          {s.url && (
            <p>
              <a href={s.url} target="_blank" rel="noreferrer noopener">
                {s.url}
              </a>
            </p>
          )}
        </div>
      </div>
      {followId ? (
        <p>
          {c('series.following')} <a href={`#/following/${followId}`}>{c('series.open')}</a>
        </p>
      ) : (
        member && (
          <form
            className="tools-card"
            onSubmit={(e) => {
              e.preventDefault()
              void action.run(async () => {
                const r = await api<{ follow: { id: string; title: string } }>('/comics/follows', 'POST', { connectionId: source.id, catalogueId: catalogue, seriesKey: item.key, ...settings })
                setFollowId(r.follow.id)
                return c('series.followed', { title: r.follow.title })
              })
            }}
          >
            <FollowFields value={settings} onChange={setSettings} />
            <button type="submit" disabled={action.busy}>
              {c('series.follow')}
            </button>
          </form>
        )
      )}
      <Notice message={action.message} />
      {detail.error && <Notice message={{ text: detail.error, error: true }} />}
      {detail.data && (
        <>
          <h3>{c('browse.chapters', { count: detail.data.chapters.length })}</h3>
          <ul className="comics-chapters">
            {detail.data.chapters.map((ch) => (
              <li key={ch.key}>
                <span>{ch.name}</span>
                {ch.scanlator && <span className="tools-muted">{ch.scanlator}</span>}
                {ch.uploadedAt && <span className="tools-muted">{day(ch.uploadedAt)}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

function Browser({ sources }: { sources: SourceConn[] }) {
  const usable = sources.filter((s) => s.enabled)
  const [sourceId, setSourceId] = useState(usable[0]?.id ?? '')
  const source = usable.find((s) => s.id === sourceId)
  const catalogues = useLoad(() => (sourceId ? api<{ catalogues: Catalogue[] }>(`/comics/sources/${sourceId}/catalogues`) : Promise.resolve({ catalogues: [] })), [sourceId])
  const [catalogue, setCatalogue] = useState('')
  const [mode, setMode] = useState<'popular' | 'latest' | 'search'>('popular')
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<SeriesItem[]>([])
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const [picked, setPicked] = useState<SeriesItem | null>(null)
  const action = useAction()
  const cats = catalogues.data?.catalogues ?? []
  const cat = cats.find((x) => x.id === catalogue)

  useEffect(() => {
    setCatalogue(cats[0]?.id ?? '')
  }, [catalogues.data])

  // Each request takes a number. An answer is dropped once a later request has started, so a
  // slow source can't put its series under another source, catalogue or search.
  const asked = useRef(0)
  const load = (next: number, m = mode) =>
    action.run(async () => {
      if (!source || !catalogue) return
      const mine = ++asked.current
      const params = new URLSearchParams({ catalogue, mode: m, page: String(next), ...(m === 'search' ? { q: query } : {}) })
      const r = await api<{ items: SeriesItem[]; hasMore: boolean }>(`/comics/sources/${source.id}/browse?${params}`)
      if (mine !== asked.current) return
      // Sources often repeat a series on the next page.
      setItems((prev) => (next === 1 ? r.items : [...prev, ...r.items.filter((x) => !prev.some((p) => p.key === x.key))]))
      setHasMore(r.hasMore)
      setPage(next)
    })

  useEffect(() => {
    asked.current++
    setItems([])
    setHasMore(false)
    setPicked(null)
    if (catalogue && mode !== 'search') void load(1)
  }, [catalogue])

  if (!usable.length) return <p>{c('browse.noSources')}</p>
  if (picked && source) return <SeriesView source={source} catalogue={catalogue} item={picked} onBack={() => setPicked(null)} />
  return (
    <div>
      <div className="tools-row comics-browse-bar">
        <label>
          {c('browse.source')}
          <select
            value={sourceId}
            onChange={(e) => {
              // The catalogue list still shown belongs to the old source until the new one answers.
              setCatalogue('')
              setSourceId(e.target.value)
            }}
          >
            {usable.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {c('browse.catalogue')}
          <select value={catalogue} onChange={(e) => setCatalogue(e.target.value)}>
            {cats.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
                {x.lang ? ` (${x.lang})` : ''}
              </option>
            ))}
          </select>
        </label>
        <button
          aria-pressed={mode === 'popular'}
          onClick={() => {
            setMode('popular')
            void load(1, 'popular')
          }}
        >
          {c('browse.mode.popular')}
        </button>
        {cat?.supportsLatest && (
          <button
            aria-pressed={mode === 'latest'}
            onClick={() => {
              setMode('latest')
              void load(1, 'latest')
            }}
          >
            {c('browse.mode.latest')}
          </button>
        )}
        <form
          className="tools-row"
          role="search"
          onSubmit={(e) => {
            e.preventDefault()
            setMode('search')
            void load(1, 'search')
          }}
        >
          <input type="search" aria-label={c('browse.searchPlaceholder')} placeholder={c('browse.searchPlaceholder')} value={query} onChange={(e) => setQuery(e.target.value)} />
          <button type="submit">{c('browse.search')}</button>
        </form>
      </div>
      {catalogues.error && <Notice message={{ text: catalogues.error, error: true }} />}
      {catalogues.data && !cats.length && <p>{c('browse.noCatalogues')}</p>}
      <Notice message={action.message} />
      {action.busy && !items.length && <p className="tools-muted">{c('common.loading')}</p>}
      {!action.busy && catalogue && !items.length && !action.message && <p>{c('browse.empty')}</p>}
      <ul className="comics-grid">
        {items.map((s) => (
          <li key={s.key}>
            <button className="comics-tile" onClick={() => setPicked(s)}>
              {s.coverUrl ? <img src={s.coverUrl} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="comics-nocover" aria-hidden="true" />}
              <span className="comics-tile-title">{s.title}</span>
              {s.followId && <span className="comics-badge">{c('browse.followed')}</span>}
            </button>
          </li>
        ))}
      </ul>
      {hasMore && (
        <button disabled={action.busy} onClick={() => void load(page + 1)}>
          {c('browse.loadMore')}
        </button>
      )}
    </div>
  )
}

/** Browse and search the catalogues of every comic source, and follow series. */
export function BrowsePage() {
  const sources = useLoad(() => api<{ sources: SourceConn[] }>('/comics/sources'))
  const admin = storedUser()?.role === 'admin'
  return (
    <RequireSignIn>
      {sources.error && <Notice message={{ text: sources.error, error: true }} />}
      {sources.data && <Browser key={sources.data.sources.map((s) => s.id).join()} sources={sources.data.sources} />}
      {admin && <SourcesPanel onChange={sources.reload} />}
    </RequireSignIn>
  )
}
