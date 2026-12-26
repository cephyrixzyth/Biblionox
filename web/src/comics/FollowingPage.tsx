import { confirmRemove } from '../components/ask'
import { useEffect, useState } from 'react'
import { href } from '../router'
import { storedUser } from '../session'
import { api } from '../tools/api'
import { Notice, RequireSignIn, Section, useAction, useLoad } from '../tools/ui'
import { FollowFields, GroupFields, type FollowSettings } from './FollowForm'
import { c, day, radarText, when, type ComicsKey } from './strings'
import type { Chapter, Follow, GroupPrefs } from './types'
import './comics.css'

/** The id after "#/following/", when the page was opened for one series. */
function openId(): string | null {
  const parts = window.location.hash.replace(/^#\/?/, '').split('/')
  return parts[0] === 'following' && parts[1] ? decodeURIComponent(parts[1]) : null
}

function useOpenId() {
  const [id, setId] = useState(openId)
  useEffect(() => {
    const on = () => setId(openId())
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  return id
}

const total = (counts: Record<string, number>) => Object.values(counts).reduce((a, b) => a + b, 0)

function SeriesDetail({ id }: { id: string }) {
  const { data, error, reload } = useLoad(() => api<{ follow: Follow; chapters: Chapter[] }>(`/comics/follows/${id}`), [id])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [editing, setEditing] = useState(false)
  const [settings, setSettings] = useState<FollowSettings | null>(null)
  const action = useAction()
  const member = ['admin', 'user'].includes(storedUser()?.role ?? '')
  // Refresh while anything is downloading.
  useEffect(() => {
    if (!data?.chapters.some((ch) => ['queued', 'downloading'].includes(ch.status))) return
    const t = setTimeout(reload, 4000)
    return () => clearTimeout(t)
  }, [data])
  if (error) return <Notice message={{ text: error, error: true }} />
  if (!data) return <p className="tools-muted">{c('common.loading')}</p>
  const { follow, chapters } = data
  const toggle = (cid: string) =>
    setSelected((s) => {
      const n = new Set(s)
      if (n.has(cid)) n.delete(cid)
      else n.add(cid)
      return n
    })
  const bulk = (path: string, message: (r: Record<string, unknown>) => string) =>
    action.run(async () => {
      const r = await api<Record<string, unknown>>(path, 'POST', { ids: [...selected] })
      setSelected(new Set())
      reload()
      return message(r)
    })
  const radar = radarText(follow.radar)
  return (
    <div className="comics-series">
      <a href="#/following">{c('series.back')}</a>
      <div className="comics-series-head">
        {follow.info.coverUrl && <img src={follow.info.coverUrl} alt="" className="comics-cover-large" referrerPolicy="no-referrer" />}
        <div>
          <h2>{follow.title}</h2>
          <p className="tools-muted">
            {follow.sourceName}
            {follow.info.catalogueName ? ` · ${follow.info.catalogueName}` : ''}
          </p>
          {radar && <p>{radar}</p>}
          <p className="tools-muted">
            {follow.lastCheckedAt ? c('following.checked', { when: when(follow.lastCheckedAt) }) : c('following.neverChecked')}
            {follow.nextCheckAt ? ` · ${c('following.next', { when: when(follow.nextCheckAt) })}` : ''}
          </p>
          {follow.lastError && <p className="tools-error">{c('following.error', { error: follow.lastError })}</p>}
          {member && (
            <div className="tools-row">
              <button
                disabled={action.busy}
                onClick={() =>
                  void action.run(async () => {
                    await api(`/comics/follows/${follow.id}/check`, 'POST')
                    setTimeout(reload, 3000)
                    return c('following.checkQueued', { title: follow.title })
                  })
                }
              >
                {c('following.check')}
              </button>
              <button
                onClick={() => {
                  setSettings({ monitor: follow.monitor, libraryId: follow.libraryId, smartChecks: follow.smartChecks, groups: follow.groups })
                  setEditing(!editing)
                }}
              >
                {c('following.settings')}
              </button>
              <button
                disabled={action.busy}
                onClick={async () => {
                  if (!(await confirmRemove(c('following.unfollowConfirm', { title: follow.title }), c('following.unfollow')))) return
                  void action.run(async () => {
                    await api(`/comics/follows/${follow.id}`, 'DELETE')
                    window.location.hash = '#/following'
                    return c('following.unfollowed', { title: follow.title })
                  })
                }}
              >
                {c('following.unfollow')}
              </button>
            </div>
          )}
        </div>
      </div>
      {editing && settings && (
        <form
          className="tools-card"
          onSubmit={(e) => {
            e.preventDefault()
            void action.run(async () => {
              await api(`/comics/follows/${follow.id}`, 'PUT', settings)
              setEditing(false)
              reload()
              return c('following.saved')
            })
          }}
        >
          <FollowFields value={settings} onChange={setSettings} />
          <button type="submit" disabled={action.busy}>
            {c('common.save')}
          </button>
        </form>
      )}
      <Notice message={action.message} />
      {member && (
        <div className="tools-row">
          <label className="tools-check">
            <input
              type="checkbox"
              checked={selected.size > 0 && selected.size === chapters.length}
              onChange={(e) => setSelected(e.target.checked ? new Set(chapters.map((ch) => ch.id)) : new Set())}
            />
            {c('following.selectAll')}
          </label>
          <button disabled={!selected.size || action.busy} onClick={() => void bulk('/comics/chapters/download', (r) => c('following.queued', { count: (r.queued as string[]).length }))}>
            {c('following.download')}
          </button>
          <button disabled={!selected.size || action.busy} onClick={() => void bulk('/comics/chapters/ignore', () => '')}>
            {c('following.ignore')}
          </button>
          <button disabled={!selected.size || action.busy} onClick={() => void bulk('/comics/chapters/unignore', () => '')}>
            {c('following.unignore')}
          </button>
        </div>
      )}
      <ul className="comics-chapters">
        {chapters.map((ch) => (
          <li key={ch.id} className={`comics-chapter comics-status-${ch.status}`}>
            {member && <input type="checkbox" aria-label={ch.name} checked={selected.has(ch.id)} onChange={() => toggle(ch.id)} />}
            <span>{ch.name}</span>
            {ch.scanlator && <span className="tools-muted">{ch.scanlator}</span>}
            {(ch.uploadedAt || ch.foundAt) && <span className="tools-muted">{day(ch.uploadedAt ?? ch.foundAt)}</span>}
            <span className="comics-badge">{c(`chapter.status.${ch.status}` as ComicsKey)}</span>
            {ch.reason && <span className="tools-muted">{ch.reason}</span>}
            {ch.status === 'failed' && ch.error && <span className="tools-error">{ch.error}</span>}
            {ch.status === 'downloaded' && ch.workId && ch.holdingId && <a href={href.read(ch.workId, ch.holdingId)}>{c('following.read')}</a>}
          </li>
        ))}
      </ul>
    </div>
  )
}

function GlobalGroups() {
  const { data, reload } = useLoad(() => api<{ groups: GroupPrefs }>('/comics/groups'))
  const [groups, setGroups] = useState<GroupPrefs | null>(null)
  const action = useAction()
  useEffect(() => {
    if (data) setGroups(data.groups)
  }, [data])
  if (!groups) return null
  return (
    <Section title={c('following.globalGroups')}>
      <p className="tools-muted">{c('following.globalHelp')}</p>
      <form
        className="tools-grid"
        onSubmit={(e) => {
          e.preventDefault()
          void action.run(async () => {
            await api('/comics/groups', 'PUT', { groups })
            reload()
            return c('following.saved')
          })
        }}
      >
        <GroupFields value={groups} onChange={setGroups} />
        <button type="submit" disabled={action.busy}>
          {c('common.save')}
        </button>
      </form>
      <Notice message={action.message} />
    </Section>
  )
}

/** Series followed at a source: what is new, what is due, and every chapter's state. */
export function FollowingPage() {
  const id = useOpenId()
  const list = useLoad(() => api<{ follows: Follow[] }>('/comics/follows'), [id])
  const admin = storedUser()?.role === 'admin'
  if (id)
    return (
      <RequireSignIn>
        <SeriesDetail key={id} id={id} />
      </RequireSignIn>
    )
  return (
    <RequireSignIn>
      {list.error && <Notice message={{ text: list.error, error: true }} />}
      {list.data && !list.data.follows.length && <p>{c('following.empty')}</p>}
      <ul className="comics-follows">
        {list.data?.follows.map((f) => (
          <li key={f.id}>
            <a className="comics-follow" href={`#/following/${encodeURIComponent(f.id)}`}>
              {f.info.coverUrl ? <img src={f.info.coverUrl} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="comics-nocover" aria-hidden="true" />}
              <span>
                <strong>{f.title}</strong>
                <span className="tools-muted">
                  {c('following.counts', { downloaded: f.counts.downloaded ?? 0, wanted: (f.counts.wanted ?? 0) + (f.counts.queued ?? 0) + (f.counts.downloading ?? 0), total: total(f.counts) })}
                </span>
                {radarText(f.radar) && <span>{radarText(f.radar)}</span>}
                {f.lastError && <span className="tools-error">{c('following.error', { error: f.lastError })}</span>}
              </span>
            </a>
          </li>
        ))}
      </ul>
      {admin && <GlobalGroups />}
    </RequireSignIn>
  )
}
