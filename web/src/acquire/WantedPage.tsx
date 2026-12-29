import { useState } from 'react'
import { storedUser } from '../session'
import { api } from '../tools/api'
import { Notice, RequireSignIn, Section, useAction, useLoad } from '../tools/ui'
import { t as common } from '../i18n'
import { a, FORMATS, sizeText, when, type AcquireKey, type Format } from './strings'
import './acquire.css'
import { FollowOthers, type OtherListing } from './FollowOthers'
import { ReadingList } from './ReadingList'
import { Fallback, type Order } from './Fallback'

export interface Wanted {
  id: string
  workId: string
  format: Format
  status: 'wanted' | 'upcoming' | 'grabbed' | 'imported' | 'ignored'
  releaseDate: string | null
  lastSearchedAt: string | null
  title: string
  authors: string[]
  series: string | null
  position: string | null
  fallback?: Order | null
  after?: Order | null
  /** One issue of a followed magazine. */
  magazine?: boolean
}

interface Follow {
  id: string
  kind: FollowKind
  weekly?: boolean
  name: string
  formats: Format[]
  since: string | null
  lastCheckedAt: string | null
  others?: OtherListing[]
}

type FollowKind = 'author' | 'series' | 'magazine'
const KIND_LABEL: Record<FollowKind, AcquireKey> = { author: 'wanted.followAuthor', series: 'wanted.followSeries', magazine: 'wanted.followMagazine' }

interface ReleaseRow {
  key: string
  title: string
  indexer: string
  protocol: string
  size: number | null
  seeders: number | null
  score: number
  rejections: string[]
  infoUrl: string | null
}

const TABS = ['wanted', 'upcoming', 'grabbed', 'calendar'] as const

/** Interactive search: every release found, best first, with why some are passed over. */
export function ReleasePicker({ item, onClose }: { item: Wanted; onClose: () => void }) {
  const { data, error } = useLoad(() => api<{ releases: ReleaseRow[]; errors: { indexer: string; error: string }[] }>(`/acquisition/wanted/${item.id}/releases`), [item.id])
  const [showRejected, setShowRejected] = useState(false)
  const action = useAction()
  const usable = (data?.releases ?? []).filter((r) => !r.rejections.length)
  const rejected = (data?.releases ?? []).filter((r) => r.rejections.length)
  const row = (r: ReleaseRow) => (
    <li key={r.key} className="tools-item">
      <div>
        <strong>{r.title}</strong>
        <div className="tools-muted">
          {[r.indexer, r.protocol, sizeText(r.size), r.seeders != null ? a('search.seeders', { count: r.seeders }) : '', a('search.score', { score: r.score })].filter(Boolean).join(' · ')}
        </div>
        {r.rejections.length > 0 && <div className="tools-muted">{a('search.why', { reasons: r.rejections.join('; ') })}</div>}
      </div>
      <button
        disabled={action.busy}
        onClick={() =>
          action.run(async () => {
            await api(`/acquisition/wanted/${item.id}/grab`, 'POST', { key: r.key })
            return a('search.grabbed')
          })
        }
      >
        {a('search.grab')}
      </button>
    </li>
  )
  return (
    <div className="tools-sheet" role="dialog" aria-modal="true" aria-label={a('search.title', { title: item.title })}>
      <h2>{a('search.title', { title: item.title })}</h2>
      <button onClick={onClose}>{a('common.close')}</button>
      <Notice message={action.message} />
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p role="status">{a('search.searching')}</p>}
      {data?.errors.length ? <p className="tools-muted">{a('search.errors', { list: data.errors.map((e) => `${e.indexer} (${e.error})`).join(', ') })}</p> : null}
      {data && !data.releases.length && <p>{a('search.none')}</p>}
      <ul className="tools-list">{usable.map(row)}</ul>
      {rejected.length > 0 && (
        <>
          <button className="tools-link" onClick={() => setShowRejected((v) => !v)} aria-expanded={showRejected}>
            {a('search.showRejected', { count: rejected.length })}
          </button>
          {showRejected && <ul className="tools-list">{rejected.map(row)}</ul>}
        </>
      )}
    </div>
  )
}

function FollowForm({ onAdded }: { onAdded: () => void }) {
  const [kind, setKind] = useState<FollowKind>('author')
  const [name, setName] = useState('')
  const [formats, setFormats] = useState<Format[]>(['ebook'])
  const [since, setSince] = useState('')
  const [weekly, setWeekly] = useState(false)
  const magazine = kind === 'magazine'
  const action = useAction()
  return (
    <form
      className="tools-grid"
      onSubmit={(e) => {
        e.preventDefault()
        void action.run(async () => {
          await api('/acquisition/follows', 'POST', { kind, name, formats, ...(magazine ? { weekly } : {}), since: since || null })
          setName('')
          onAdded()
          return a('wanted.followAdded', { name })
        })
      }}
    >
      <label>
        {a('wanted.followKind')}
        <select value={kind} onChange={(e) => {
            const next = e.target.value as FollowKind
            setKind(next)
            // Old issues pile up fast, so a magazine starts from now unless told otherwise.
            setSince(next === 'magazine' ? new Date().toLocaleDateString('en-CA') : '')
          }}>
          {(Object.keys(KIND_LABEL) as FollowKind[]).map((k) => (
            <option key={k} value={k}>
              {a(KIND_LABEL[k])}
            </option>
          ))}
        </select>
      </label>
      <label>
        {a('wanted.followName')}
        <input value={name} onChange={(e) => setName(e.target.value)} required />
      </label>
      {magazine ? (
        <label>
          {a('wanted.followOften')}
          <select value={weekly ? 'weekly' : 'monthly'} onChange={(e) => setWeekly(e.target.value === 'weekly')}>
            <option value="monthly">{a('wanted.followMonthly')}</option>
            <option value="weekly">{a('wanted.followWeekly')}</option>
          </select>
        </label>
      ) : (
        <fieldset className="tools-check">
          <legend className="tools-muted">{a('wanted.followFormats')}</legend>
          {FORMATS.map((f) => (
            <label key={f} className="tools-check">
              <input type="checkbox" checked={formats.includes(f)} onChange={(e) => setFormats((cur) => (e.target.checked ? [...cur, f] : cur.filter((x) => x !== f)))} />
              {a(`format.${f}` as AcquireKey)}
            </label>
          ))}
        </fieldset>
      )}
      <label>
        {a(magazine ? 'wanted.followSinceIssues' : 'wanted.followSince')}
        <input type="date" value={since} onChange={(e) => setSince(e.target.value)} />
      </label>
      <button className="primary" disabled={action.busy || !name.trim() || !formats.length}>
        {a('wanted.follow')}
      </button>
      <Notice message={action.message} />
    </form>
  )
}

function Calendar() {
  const { data } = useLoad(() => api<{ entries: Wanted[] }>('/acquisition/calendar'))
  const action = useAction()
  const [feed, setFeed] = useState<string | null>(null)
  const months = new Map<string, Wanted[]>()
  for (const e of data?.entries ?? []) {
    const m = (e.releaseDate ?? '').slice(0, 7)
    months.set(m, [...(months.get(m) ?? []), e])
  }
  return (
    <>
      {data && !data.entries.length && <p>{a('wanted.calendarEmpty')}</p>}
      {[...months].map(([month, entries]) => (
        <section key={month} aria-label={month}>
          <h3>{new Date(`${month}-01T00:00:00`).toLocaleDateString(undefined, { year: 'numeric', month: 'long' })}</h3>
          <ul className="tools-list">
            {entries.map((e) => (
              <li key={e.id}>
                <strong>{e.releaseDate}</strong> {e.title} <span className="tools-muted">{e.authors.length ? a('wanted.by', { authors: e.authors.join(', ') }) : ''} · {a(`format.${e.format}` as AcquireKey)}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
      <p className="tools-help">{a('wanted.calendarHelp')}</p>
      <button disabled={action.busy} onClick={() => action.run(async () => setFeed((await api<{ url: string }>('/acquisition/calendar/link', 'POST', {})).url))}>
        {a('wanted.calendarFeed')}
      </button>
      {feed && (
        <p>
          <input readOnly value={feed} aria-label={a('wanted.calendarFeed')} size={60} onFocus={(e) => e.target.select()} />
        </p>
      )}
      <Notice message={action.message} />
    </>
  )
}

export function WantedPage() {
  const [tab, setTab] = useState<(typeof TABS)[number]>('wanted')
  const [picking, setPicking] = useState<Wanted | null>(null)
  const list = useLoad(() => api<{ wanted: Wanted[] }>('/acquisition/wanted?status=wanted,upcoming,grabbed'))
  const follows = useLoad(() => api<{ follows: Follow[] }>('/acquisition/follows'))
  const action = useAction()
  const items = (list.data?.wanted ?? []).filter((w) => w.status === tab)
  const count = (t: string) => (list.data?.wanted ?? []).filter((w) => w.status === t).length

  return (
    <RequireSignIn>
      <div className="tabs" role="group" aria-label={common('nav.wanted')}>
        {TABS.map((t) => (
          <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>
            {a(`wanted.tab.${t}` as AcquireKey, { count: count(t) })}
          </button>
        ))}
      </div>
      {list.error && <p role="alert">{list.error}</p>}
      <Notice message={action.message} />
      {tab === 'calendar' ? (
        <Calendar />
      ) : (
        <>
          {list.data && !items.length && <p>{a('wanted.empty')}</p>}
          <ul className="tools-list">
            {items.map((w) => (
              <li key={w.id} className="tools-item">
                <div>
                  <strong>{w.title}</strong>
                  {w.series && <span className="tools-muted"> · {w.series}{w.position ? ` #${w.position}` : ''}</span>}
                  <div className="tools-muted">
                    {[w.authors.length ? a('wanted.by', { authors: w.authors.join(', ') }) : '', a(`format.${w.format}` as AcquireKey), w.releaseDate ? a('wanted.releases', { date: w.releaseDate }) : '', w.status === 'wanted' ? (w.lastSearchedAt ? a('wanted.searched', { when: when(w.lastSearchedAt) }) : a('wanted.neverSearched')) : '']
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                  {w.status !== 'grabbed' && !w.magazine && <Fallback item={w} onChange={list.reload} />}
                </div>
                <div className="tools-actions">
                  {w.status === 'wanted' && (
                    <>
                      <button
                        disabled={action.busy}
                        onClick={() =>
                          action.run(async () => {
                            await api(`/acquisition/wanted/${w.id}/search`, 'POST', {})
                            return a('wanted.searchQueued', { title: w.title })
                          })
                        }
                      >
                        {a('wanted.search')}
                      </button>
                      <button onClick={() => setPicking(w)}>{a('wanted.pick')}</button>
                    </>
                  )}
                  {w.status !== 'grabbed' && (
                    <button
                      disabled={action.busy}
                      onClick={() =>
                        action.run(async () => {
                          await api(`/acquisition/wanted/${w.id}`, 'PATCH', { status: 'ignored' })
                          list.reload()
                        })
                      }
                    >
                      {a('wanted.ignore')}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {['admin', 'user'].includes(storedUser()?.role ?? '') && <ReadingList onAdded={list.reload} />}
      <Section title={a('wanted.follows')}>
        <FollowForm
          onAdded={() => {
            follows.reload()
            setTimeout(list.reload, 1500)
          }}
        />
        <ul className="tools-list">
          {(follows.data?.follows ?? []).map((f) => (
            <li key={f.id} className="tools-item">
              <div>
                <strong>{f.name}</strong>
                <span className="tools-muted">
                  {' '}
                  · {a(KIND_LABEL[f.kind])} · {f.kind === 'magazine' ? a(f.weekly ? 'wanted.followWeekly' : 'wanted.followMonthly') : f.formats.map((x) => a(`format.${x}` as AcquireKey)).join(', ')}
                  {f.lastCheckedAt ? ` · ${a('wanted.checked', { when: when(f.lastCheckedAt) })}` : ''}
                </span>
              </div>
              <div className="tools-actions">
                <button disabled={action.busy} onClick={() => action.run(async () => void (await api(`/acquisition/follows/${f.id}/refresh`, 'POST', {})))}>
                  {a('wanted.refresh')}
                </button>
                <button
                  disabled={action.busy}
                  onClick={() =>
                    action.run(async () => {
                      await api(`/acquisition/follows/${f.id}`, 'DELETE')
                      follows.reload()
                      list.reload()
                    })
                  }
                >
                  {a('wanted.unfollow')}
                </button>
              </div>
              <FollowOthers
                followId={f.id}
                name={f.name}
                others={f.others ?? []}
                onWanted={() => {
                  follows.reload()
                  list.reload()
                }}
              />
            </li>
          ))}
        </ul>
      </Section>
      {picking && (
        <ReleasePicker
          item={picking}
          onClose={() => {
            setPicking(null)
            list.reload()
          }}
        />
      )}
    </RequireSignIn>
  )
}
