import { useState } from 'react'
import { storedUser } from '../session'
import { api } from '../tools/api'
import { Notice, RequireSignIn, Section, useAction, useLoad } from '../tools/ui'
import { LinkRequest } from './LinkRequest'
import { a, FORMATS, when, type AcquireKey, type Format } from './strings'

interface Candidate {
  title: string
  authors?: string[]
  isbn?: string
  publishedDate?: string
  coverUrl?: string
}

interface RequestRow {
  id: string
  title: string
  author: string | null
  format: Format
  status: string
  note: string | null
  reply: string | null
  username: string | null
  createdAt: string
}

interface Quota {
  limit: number
  days: number
  used: number
  left: number
}

function AskForm({ onSent }: { onSent: () => void }) {
  const [q, setQ] = useState('')
  const [format, setFormat] = useState<Format>('ebook')
  const [note, setNote] = useState('')
  const [candidates, setCandidates] = useState<Candidate[] | null>(null)
  const action = useAction()
  const send = (body: Record<string, unknown>) =>
    action.run(async () => {
      const r = await api<RequestRow>('/requests', 'POST', { format, note: note || undefined, ...body })
      setCandidates(null)
      setQ('')
      setNote('')
      onSent()
      return a('requests.sent', { status: a(`requests.status.${r.status}` as AcquireKey) })
    })
  return (
    <>
      <form
        className="tools-grid"
        onSubmit={(e) => {
          e.preventDefault()
          void action.run(async () => setCandidates((await api<{ candidates: Candidate[] }>(`/requests/lookup?format=${format}&q=${encodeURIComponent(q)}`)).candidates))
        }}
      >
        <label>
          {a('requests.lookup')}
          <input value={q} onChange={(e) => setQ(e.target.value)} required />
        </label>
        <label>
          {a('requests.format')}
          <select value={format} onChange={(e) => setFormat(e.target.value as Format)}>
            {FORMATS.map((f) => (
              <option key={f} value={f}>
                {a(`format.${f}` as AcquireKey)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {a('requests.note')}
          <input value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <button className="primary" disabled={action.busy || !q.trim()}>
          {a('requests.find')}
        </button>
      </form>
      <Notice message={action.message} />
      {candidates && (
        <div className="tools-card">
          <p className="tools-help">{a('requests.pickHelp')}</p>
          <ul className="tools-list">
            {candidates.map((c, i) => (
              <li key={`${c.title}-${i}`} className="tools-item">
                <div>
                  <strong>{c.title}</strong>
                  <span className="tools-muted">
                    {c.authors?.length ? ` · ${c.authors.join(', ')}` : ''}
                    {c.publishedDate ? ` · ${c.publishedDate}` : ''}
                  </span>
                </div>
                <button disabled={action.busy} onClick={() => send({ title: c.title, candidate: c })}>
                  {a('requests.send')}
                </button>
              </li>
            ))}
          </ul>
          <button className="tools-link" disabled={action.busy} onClick={() => send({ title: q })}>
            {a('requests.useTyped', { title: q })}
          </button>
        </div>
      )}
    </>
  )
}

export function RequestsPage() {
  const isAdmin = storedUser()?.role === 'admin'
  const [all, setAll] = useState(isAdmin)
  const { data, error, reload } = useLoad(() => api<{ requests: RequestRow[]; quota: Quota }>(`/requests${all ? '?all=1' : ''}`), [all])
  const action = useAction()
  const [declining, setDeclining] = useState<string | null>(null)
  const [reply, setReply] = useState('')
  const [linking, setLinking] = useState<string | null>(null)
  return (
    <RequireSignIn>
      <Section title={a('requests.ask')}>
        {data && !isAdmin && <p className="tools-help">{a('requests.quota', { left: data.quota.left, limit: data.quota.limit, days: data.quota.days })}</p>}
        <AskForm onSent={reload} />
      </Section>
      <Section title={all ? a('requests.all') : a('requests.mine')}>
        {isAdmin && (
          <div className="tabs" role="group" aria-label={a('requests.all')}>
            <button aria-pressed={all} onClick={() => setAll(true)}>
              {a('requests.all')}
            </button>
            <button aria-pressed={!all} onClick={() => setAll(false)}>
              {a('requests.mine')}
            </button>
          </div>
        )}
        {error && <p role="alert">{error}</p>}
        <Notice message={action.message} />
        {data && !data.requests.length && <p>{a('common.none')}</p>}
        <ul className="tools-list">
          {(data?.requests ?? []).map((r) => (
            <li key={r.id}>
              <div className="tools-item">
                <div>
                  <strong>{r.title}</strong>
                  <span className="tools-muted">
                    {r.author ? ` · ${r.author}` : ''} · {a(`format.${r.format}` as AcquireKey)} · {a(`requests.status.${r.status}` as AcquireKey)}
                    {all && r.username ? ` · ${a('requests.from', { user: r.username })}` : ''} · {when(r.createdAt)}
                  </span>
                  {r.note && <div>{r.note}</div>}
                  {r.reply && <div className="tools-muted">{a('requests.reply', { reply: r.reply })}</div>}
                </div>
                <div className="tools-actions">
                  {isAdmin && ['pending', 'failed', 'declined'].includes(r.status) && (
                    <button disabled={action.busy} onClick={() => action.run(async () => void (await api(`/requests/${r.id}/approve`, 'POST', {}), reload()))}>
                      {a('requests.approve')}
                    </button>
                  )}
                  {isAdmin && ['pending', 'approved', 'failed'].includes(r.status) && <button onClick={() => setDeclining(r.id)}>{a('requests.decline')}</button>}
                  {isAdmin && r.status !== 'available' && (
                    <button aria-expanded={linking === r.id} onClick={() => setLinking(linking === r.id ? null : r.id)}>
                      {a('requests.link')}
                    </button>
                  )}
                  {r.status === 'pending' && !all && (
                    <button disabled={action.busy} onClick={() => action.run(async () => void (await api(`/requests/${r.id}`, 'DELETE'), reload()))}>
                      {a('requests.withdraw')}
                    </button>
                  )}
                </div>
              </div>
              {linking === r.id && (
                <LinkRequest
                  requestId={r.id}
                  title={r.title}
                  onDone={() => {
                    setLinking(null)
                    reload()
                  }}
                />
              )}
              {declining === r.id && (
                <form
                  className="tools-row"
                  onSubmit={(e) => {
                    e.preventDefault()
                    void action.run(async () => {
                      await api(`/requests/${r.id}/decline`, 'POST', { reply })
                      setDeclining(null)
                      setReply('')
                      reload()
                    })
                  }}
                >
                  <label>
                    {a('requests.declineReply')}
                    <input value={reply} onChange={(e) => setReply(e.target.value)} />
                  </label>
                  <button className="primary">{a('requests.decline')}</button>
                  <button type="button" onClick={() => setDeclining(null)}>
                    {a('common.cancel')}
                  </button>
                </form>
              )}
            </li>
          ))}
        </ul>
      </Section>
    </RequireSignIn>
  )
}
