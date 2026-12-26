import { useState } from 'react'
import { api } from '../tools/api'
import { Notice, useAction } from '../tools/ui'
import { a } from './strings'
import './link-request.css'

interface Found {
  id: string
  title: string
  contributors: { name: string; role: string }[]
  formats: string[]
}

/** Picks the library book that answers a request, for when their names differ. */
export function LinkRequest({ requestId, title, onDone }: { requestId: string; title: string; onDone: () => void }) {
  const [q, setQ] = useState(title)
  const [found, setFound] = useState<Found[] | null>(null)
  const action = useAction()
  return (
    <div className="link-request">
      <form
        className="tools-row"
        onSubmit={(e) => {
          e.preventDefault()
          void action.run(async () => setFound((await api<{ works: Found[] }>(`/works?limit=10&q=${encodeURIComponent(q)}`)).works))
        }}
      >
        <label>
          {a('requests.linkSearch', { title })}
          <input value={q} onChange={(e) => setQ(e.target.value)} required />
        </label>
        <button disabled={action.busy || !q.trim()}>{a('requests.linkFind')}</button>
      </form>
      <Notice message={action.message} />
      {found && !found.length && <p role="status">{a('requests.linkNone')}</p>}
      <ul className="tools-list">
        {(found ?? []).map((w) => (
          <li key={w.id} className="tools-item">
            <div>
              <strong>{w.title}</strong>
              <span className="tools-muted"> · {w.contributors.filter((c) => c.role === 'author').map((c) => c.name).join(', ')} · {w.formats.join(', ')}</span>
            </div>
            <button
              disabled={action.busy}
              aria-label={a('requests.linkThisFor', { title: w.title })}
              onClick={() =>
                action.run(async () => {
                  await api(`/requests/${requestId}/link`, 'POST', { workId: w.id })
                  onDone()
                })
              }
            >
              {a('requests.linkThis')}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
