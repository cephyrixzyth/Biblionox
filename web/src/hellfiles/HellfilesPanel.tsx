import { useEffect, useState } from 'react'
import { useApp } from '../context'
import { api, download } from '../tools/api'
import { Notice, useAction, useLoad } from '../tools/ui'
import { ACTIVE, bytes, hf, type HellfilesKey, type Run } from './strings'

interface HoldingOffer {
  enabled: boolean
  custom?: boolean
  files: { id: string; name: string; actions: string[]; transcript: boolean }[]
  runs: Run[]
}

/** One line for a run: what, where it is, and what came of it. */
export function RunLine({ run, onCancel }: { run: Run; onCancel?: () => void }) {
  const active = ACTIVE.includes(run.status)
  const size = run.finalSize != null && run.originalSize != null ? ` (${bytes(run.originalSize)} → ${bytes(run.finalSize)})` : ''
  return (
    <li>
      <strong>{hf(`action.${run.action}` as HellfilesKey)}</strong> · {run.name} · {hf(`status.${run.status}` as HellfilesKey)}
      {active && run.progress > 0 && ` ${Math.round(run.progress * 100)}%`}
      {run.status === 'done' && (run.summary ?? (run.resultName ? `: ${run.resultName}` : '')) + size}
      {run.error && <span className="tools-error"> {run.error}</span>}
      {active && onCancel && (
        <>
          {' '}
          <button type="button" className="link" onClick={onCancel}>
            {hf('cancel')}
          </button>
        </>
      )}
    </li>
  )
}

/** On a book's copy: what Hellfiles can do to its files, and how earlier sends went. */
export function HellfilesPanel({ holdingId, onChanged }: { holdingId: string; onChanged: () => Promise<void> }) {
  const { user } = useApp()
  const [open, setOpen] = useState(false)
  const offer = useLoad(() => api<HoldingOffer>(`/hellfiles/holdings/${holdingId}`), [holdingId])
  const action = useAction()
  const [flows, setFlows] = useState<{ uid: string; name: string }[] | null>(null)
  const [flow, setFlow] = useState('')
  const busy = offer.data?.runs.some((r) => ACTIVE.includes(r.status)) ?? false

  // Follows runs until they end, then refreshes the book (its file may have a new name).
  useEffect(() => {
    if (!busy) return
    const id = setTimeout(async () => {
      offer.reload()
    }, 3000)
    return () => clearTimeout(id)
  }, [busy, offer.data])
  const [wasBusy, setWasBusy] = useState(false)
  useEffect(() => {
    if (wasBusy && !busy) void onChanged()
    setWasBusy(busy)
  }, [busy])

  if (!['admin', 'user'].includes(user.role)) return null
  const data = offer.data
  if (!data?.enabled) return null
  const anything = data.files.some((f) => f.actions.length || f.transcript) || data.runs.length || (data.custom && user.role === 'admin')
  if (!anything) return null

  const start = (fileId: string, act: string, flowUid?: string) =>
    action.run(async () => {
      await api('/hellfiles/runs', 'POST', { action: act, fileId, flowUid })
      offer.reload()
      return hf('book.started')
    })

  return (
    <details className="hellfiles-panel" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>{hf('book.title')}</summary>
      {data.files.map((f) => (
        <div key={f.id} className="row wrap">
          <span className="muted">{f.name}</span>
          {f.actions.map((a) => (
            <button key={a} type="button" disabled={action.busy} onClick={() => void start(f.id, a)}>
              {hf(`action.${a}` as HellfilesKey)}
            </button>
          ))}
          {f.transcript && (
            <button type="button" className="link" onClick={() => void download(`/hellfiles/transcripts/${f.id}`, f.name.replace(/\.[^.]+$/, '') + '.srt')}>
              {hf('book.transcript')}
            </button>
          )}
          {data.custom && user.role === 'admin' && (
            <span className="row">
              {flows ? (
                <>
                  <select aria-label={hf('book.customFlow')} value={flow} onChange={(e) => setFlow(e.target.value)}>
                    <option value="">{hf('flowNone')}</option>
                    {flows.map((x) => (
                      <option key={x.uid} value={x.uid}>
                        {x.name}
                      </option>
                    ))}
                  </select>
                  <button type="button" disabled={!flow || action.busy} onClick={() => void start(f.id, 'custom', flow)}>
                    {hf('book.run')}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="link"
                  onClick={() => void action.run(async () => setFlows((await api<{ flows: { uid: string; name: string }[] }>('/hellfiles/flows')).flows))}
                >
                  {hf('action.custom')}
                </button>
              )}
            </span>
          )}
        </div>
      ))}
      <Notice message={action.message} />
      {data.runs.length > 0 && (
        <ul className="hellfiles-runs">
          {data.runs.map((r) => (
            <RunLine
              key={r.id}
              run={r}
              onCancel={() =>
                void action.run(async () => {
                  await api(`/hellfiles/runs/${r.id}/cancel`, 'POST')
                  offer.reload()
                })
              }
            />
          ))}
        </ul>
      )}
    </details>
  )
}
