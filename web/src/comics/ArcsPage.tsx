import { confirmRemove } from '../components/ask'
import { useEffect, useState } from 'react'
import { href } from '../router'
import { storedUser } from '../session'
import { api, download } from '../tools/api'
import { Notice, RequireSignIn, Section, useAction, useLoad } from '../tools/ui'
import { c } from './strings'
import './comics.css'

interface ArcSummary {
  id: string
  name: string
  description: string | null
  count: number
}

interface ArcWork {
  workId: string
  title: string
  position: string | null
  holdingId: string | null
}

interface Arc {
  id: string
  name: string
  description: string | null
  works: ArcWork[]
  hasCblSource: boolean
  canEdit: boolean
}

interface CblPreview {
  name: string
  entries: { series: string; number: string; candidates: { workId: string; title: string }[] }[]
}

function CblImport({ onImported }: { onImported: (id: string) => void }) {
  const action = useAction()
  const [draft, setDraft] = useState<{ xml: string; preview: CblPreview } | null>(null)
  const [selections, setSelections] = useState<(string | null)[]>([])
  return (
    <Section title={c('arcs.cblImport')}>
      <input type="file" accept=".cbl,.xml" aria-label={c('arcs.cblImport')} disabled={action.busy} onChange={(event) => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (!file) return
        setDraft(null)
        void action.run(async () => {
          if (file.size > 500_000) throw new Error(c('arcs.cblSize'))
          const xml = await file.text()
          const preview = await api<CblPreview>('/comics/arcs/cbl/preview', 'POST', { xml })
          setSelections(preview.entries.map((entry) => entry.candidates.length === 1 ? entry.candidates[0].workId : null))
          setDraft({ xml, preview })
        })
      }} />
      {draft && (
        <>
          <h3>{draft.preview.name}</h3>
          <ol className="tools-list">
            {draft.preview.entries.map((entry, index) => (
              <li key={index}>
                <label>
                  {entry.series} #{entry.number}{' '}
                  <select value={selections[index] ?? ''} disabled={!entry.candidates.length || action.busy}
                    onChange={(event) => {
                      const value = event.target.value || null
                      setSelections((previous) => previous.map((item, i) => i === index ? value : item))
                    }}>
                    <option value="">{entry.candidates.length ? c('arcs.cblSkip') : c('arcs.notHere')}</option>
                    {entry.candidates.map((candidate) => <option key={candidate.workId} value={candidate.workId}>{candidate.title}</option>)}
                  </select>
                </label>
              </li>
            ))}
          </ol>
          <button disabled={action.busy || !selections.some(Boolean)} onClick={() => action.run(async () => {
            const result = await api<Arc>('/comics/arcs/cbl', 'POST', { xml: draft.xml, selections })
            onImported(result.id)
            setDraft(null)
            return c('arcs.saved')
          })}>{c('arcs.cblApply')}</button>
        </>
      )}
      <Notice message={action.message} />
    </Section>
  )
}

function ArcEditor({ id, onRemoved }: { id: string; onRemoved: () => void }) {
  const { data, error, reload } = useLoad(() => api<Arc>(`/comics/arcs/${id}`), [id])
  const [order, setOrder] = useState<ArcWork[]>([])
  const [q, setQ] = useState('')
  const [found, setFound] = useState<{ id: string; title: string }[]>([])
  const action = useAction()
  const member = data?.canEdit && ['admin', 'user'].includes(storedUser()?.role ?? '')
  useEffect(() => {
    if (data) setOrder(data.works)
  }, [data])
  if (error) return <Notice message={{ text: error, error: true }} />
  if (!data) return <p className="tools-muted">{c('common.loading')}</p>
  const move = (i: number, by: number) =>
    setOrder((o) => {
      const n = [...o]
      const j = i + by
      if (j < 0 || j >= n.length) return o
      ;[n[i], n[j]] = [n[j], n[i]]
      return n
    })
  return (
    <div className="tools-card">
      <h3>{data.name}</h3>
      {data.description && <p>{data.description}</p>}
      <button disabled={action.busy} onClick={() => action.run(() => download(`/comics/arcs/${id}/cbl`, 'reading-list.cbl'))}>{c('arcs.cblExport')}</button>
      {data.hasCblSource && (
        <button disabled={action.busy} onClick={() => action.run(() => download(`/comics/arcs/${id}/cbl/source`, 'original-reading-list.cbl'))}>{c('arcs.cblSource')}</button>
      )}
      <ol className="comics-arc">
        {order.map((w, i) => (
          <li key={w.workId}>
            {w.holdingId ? <a href={href.issue(w.workId, w.holdingId, { list: id })}>{w.title}</a> : <a href={href.work(w.workId)}>{w.title}</a>}
            {!w.holdingId && <span className="tools-muted">{c('arcs.notHere')}</span>}
            {member && (
              <>
                <button aria-label={`${c('arcs.up')}: ${w.title}`} onClick={() => move(i, -1)}>
                  ↑
                </button>
                <button aria-label={`${c('arcs.down')}: ${w.title}`} onClick={() => move(i, 1)}>
                  ↓
                </button>
                <button onClick={() => setOrder((o) => o.filter((x) => x.workId !== w.workId))}>{c('common.remove')}</button>
              </>
            )}
          </li>
        ))}
      </ol>
      {member && (
        <>
          <form
            className="tools-row"
            role="search"
            onSubmit={(e) => {
              e.preventDefault()
              void action.run(async () => {
                const r = await api<{ works: { id: string; title: string }[] }>(`/works?limit=20&q=${encodeURIComponent(q)}`)
                setFound(r.works)
              })
            }}
          >
            <input type="search" aria-label={c('arcs.find')} placeholder={c('arcs.find')} value={q} onChange={(e) => setQ(e.target.value)} />
            <button type="submit">{c('arcs.add')}</button>
          </form>
          <ul className="tools-list">
            {found
              .filter((w) => !order.some((o) => o.workId === w.id))
              .map((w) => (
                <li key={w.id}>
                  <button onClick={() => setOrder((o) => [...o, { workId: w.id, title: w.title, position: null, holdingId: null }])}>+ {w.title}</button>
                </li>
              ))}
          </ul>
          <div className="tools-row">
            <button
              disabled={action.busy}
              onClick={() =>
                void action.run(async () => {
                  await api(`/comics/arcs/${id}`, 'PUT', { workIds: order.map((w) => w.workId) })
                  reload()
                  return c('arcs.saved')
                })
              }
            >
              {c('arcs.saveOrder')}
            </button>
            <button
              disabled={action.busy}
              onClick={async () => {
                if (!(await confirmRemove(c('arcs.removeConfirm', { name: data.name }), c('arcs.remove')))) return
                void action.run(async () => {
                  await api(`/comics/arcs/${id}`, 'DELETE')
                  onRemoved()
                })
              }}
            >
              {c('arcs.remove')}
            </button>
          </div>
        </>
      )}
      <Notice message={action.message} />
    </div>
  )
}

/** Story arcs: reading orders across issues and series. */
export function ArcsPage() {
  const list = useLoad(() => api<{ arcs: ArcSummary[] }>('/comics/arcs'))
  const [open, setOpen] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const action = useAction()
  const member = ['admin', 'user'].includes(storedUser()?.role ?? '')
  return (
    <RequireSignIn>
      {list.error && <Notice message={{ text: list.error, error: true }} />}
      {list.data && !list.data.arcs.length && <p>{c('arcs.empty')}</p>}
      <ul className="tools-list">
        {list.data?.arcs.map((arc) => (
          <li key={arc.id}>
            <button aria-expanded={open === arc.id} onClick={() => setOpen(open === arc.id ? null : arc.id)}>
              {arc.name}
            </button>{' '}
            <span className="tools-muted">{c('arcs.issues', { count: arc.count })}</span>
            {open === arc.id && (
              <ArcEditor
                id={arc.id}
                onRemoved={() => {
                  setOpen(null)
                  list.reload()
                }}
              />
            )}
          </li>
        ))}
      </ul>
      {member && <CblImport onImported={(id) => { list.reload(); setOpen(id) }} />}
      {member && (
        <Section title={c('arcs.new')}>
          <form
            className="tools-grid"
            onSubmit={(e) => {
              e.preventDefault()
              void action.run(async () => {
                const arc = await api<{ id: string; name: string }>('/comics/arcs', 'POST', { name, description })
                setName('')
                setDescription('')
                list.reload()
                setOpen(arc.id)
                return c('arcs.created', { name: arc.name })
              })
            }}
          >
            <label>
              {c('arcs.name')}
              <input value={name} required onChange={(e) => setName(e.target.value)} />
            </label>
            <label>
              {c('arcs.description')}
              <input value={description} onChange={(e) => setDescription(e.target.value)} />
            </label>
            <button type="submit" disabled={action.busy}>
              {c('arcs.create')}
            </button>
          </form>
          <Notice message={action.message} />
        </Section>
      )}
    </RequireSignIn>
  )
}
