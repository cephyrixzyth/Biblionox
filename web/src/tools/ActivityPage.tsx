import { useState } from 'react'
import { href } from '../router'
import { api } from './api'
import { s } from './strings'
import { Notice, RequireSignIn, useAction, useLoad } from './ui'

export interface ActivityEventInfo {
  id: string
  at: string
  username: string | null
  action: string
  workId: string | null
  summary: string | null
}

export function ActivityList({ events }: { events: ActivityEventInfo[] }) {
  return (
    <table className="tools-table">
      <thead>
        <tr>
          <th>{s('activity.when')}</th>
          <th>{s('activity.who')}</th>
          <th>{s('activity.what')}</th>
        </tr>
      </thead>
      <tbody>
        {events.map((e) => (
          <tr key={e.id}>
            <td>{new Date(e.at).toLocaleString()}</td>
            <td>{e.username ?? s('activity.server')}</td>
            <td>
              {e.summary ?? e.action}
              {e.summary && <span className="tools-muted"> · {e.action}</span>}
              {e.workId && (
                <>
                  {' '}
                  <a href={href.work(e.workId)}>{s('activity.book')}</a>
                </>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** Who changed what in the library, newest first. */
export function ActivityPage() {
  const [older, setOlder] = useState<ActivityEventInfo[]>([])
  const { data, error } = useLoad(() => api<{ events: ActivityEventInfo[] }>('/activity?limit=100'))
  const action = useAction()
  const events = [...(data?.events ?? []), ...older]
  const last = events[events.length - 1]
  return (
    <RequireSignIn>
      <p className="tools-help">{s('activity.help')}</p>
      {error && <p role="alert">{error}</p>}
      <Notice message={action.message} />
      {data && !events.length && <p>{s('activity.none')}</p>}
      {!!events.length && <ActivityList events={events} />}
      {last && events.length % 100 === 0 && (
        <button
          disabled={action.busy}
          onClick={() =>
            action.run(async () => {
              const r = await api<{ events: ActivityEventInfo[] }>(`/activity?limit=100&before=${encodeURIComponent(last.at)}`)
              setOlder((o) => [...o, ...r.events])
            })
          }
        >
          {s('activity.more')}
        </button>
      )}
    </RequireSignIn>
  )
}

/** A book's own history, for admins on its page. */
export function BookHistory({ workId }: { workId: string }) {
  const [open, setOpen] = useState(false)
  const { data } = useLoad(() => (open ? api<{ events: ActivityEventInfo[] }>(`/works/${workId}/activity`) : Promise.resolve(null)), [open, workId])
  return (
    <details onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>{s('activity.history')}</summary>
      {data && (data.events.length ? <ActivityList events={data.events} /> : <p className="tools-muted">{s('activity.none')}</p>)}
    </details>
  )
}
