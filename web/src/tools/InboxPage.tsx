import { useEffect, useRef, useState } from 'react'
import { AddBooksSection } from './AddBooks'
import { api, waitForJob } from './api'
import { joinNames, splitNames } from '../lib/names'
import { s } from './strings'
import { Notice, RequireSignIn, Section, useAction, useLoad } from './ui'

interface Candidate {
  title: string
  authors?: string[]
  publisher?: string
  publishedDate?: string
  isbn?: string
  series?: { name: string; position?: string }[]
  provider: string
  confidence?: number
}
interface Item {
  id: string
  path: string
  format: string
  size: number
  detected: { title: string; authors: string[]; series?: string; position?: string; isbn?: string; narrator?: string; from: string; files: { path: string }[] }
  candidates: Candidate[]
}
interface LibraryOption {
  id: string
  name: string
  type: string
  template: string
}
interface Move {
  title: string
  fromFolder: string
  toFolder: string
  conflict?: string
}
interface Batch {
  id: string
  label: string
  status: string
  createdAt: string
}

const FORMATS_FOR: Record<string, string[]> = {
  books: ['ebook', 'audiobook'],
  audiobooks: ['audiobook'],
  comics: ['comic'],
  manga: ['comic'],
  podcasts: ['audiobook'],
  physical: []
}

function ReviewSheet({ id, onClose }: { id: string; onClose: (changed: boolean) => void }) {
  const { data, reload } = useLoad(() => api<{ item: Item; libraries: LibraryOption[] }>(`/inbox/${id}`), [id])
  const action = useAction()
  const [form, setForm] = useState({ title: '', authors: '', series: '', position: '', isbn: '', libraryId: '', move: true })
  const [picked, setPicked] = useState<Candidate | null>(null)

  // Filled in once for each item: reading the item again (after "Find matches") keeps what was typed.
  const filled = useRef<string | null>(null)
  useEffect(() => {
    if (!data || filled.current === id) return
    filled.current = id
    const d = data.item.detected
    const fits = data.libraries.filter((l) => FORMATS_FOR[l.type]?.includes(data.item.format))
    setForm((f) => ({
      ...f,
      title: d.title,
      authors: joinNames(d.authors),
      series: d.series ?? '',
      position: d.position ?? '',
      isbn: d.isbn ?? '',
      libraryId: f.libraryId || fits[0]?.id || ''
    }))
  }, [data])

  if (!data) return null
  const { item, libraries } = data
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value })
  const use = (c: Candidate) => {
    setPicked(c)
    setForm({
      ...form,
      title: c.title,
      authors: joinNames(c.authors ?? []),
      series: c.series?.[0]?.name ?? form.series,
      position: c.series?.[0]?.position ?? form.position,
      isbn: c.isbn ?? form.isbn
    })
  }
  const library = libraries.find((l) => l.id === form.libraryId)

  return (
    <div className="tools-sheet" role="dialog" aria-modal="true" aria-label={s('inbox.sheet', { title: item.detected.title })}>
      <h2>{s('inbox.sheet', { title: item.detected.title })}</h2>
      <p className="tools-muted">
        {item.format} · {item.detected.files.length} file(s) · {s('inbox.foundIn', { from: item.detected.from })}
      </p>
      <div className="tools-grid">
        <label>
          {s('common.title')}
          <input value={form.title} onChange={set('title')} required />
        </label>
        <label>
          {s('common.authors')}
          <input value={form.authors} onChange={set('authors')} />
        </label>
        <label>
          {s('common.series')}
          <input value={form.series} onChange={set('series')} />
        </label>
        <label>
          {s('common.position')}
          <input value={form.position} onChange={set('position')} />
        </label>
        <label>
          {s('common.isbn')}
          <input value={form.isbn} onChange={set('isbn')} />
        </label>
        <label>
          {s('common.library')}
          <select value={form.libraryId} onChange={set('libraryId')}>
            {libraries
              .filter((l) => FORMATS_FOR[l.type]?.includes(item.format))
              .map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
          </select>
        </label>
      </div>
      <label className="tools-check">
        <input type="checkbox" checked={form.move} onChange={(e) => setForm({ ...form, move: e.target.checked })} />
        {s('inbox.move')}
      </label>
      {form.move && library && <p className="tools-muted">{s('inbox.destination', { path: library.template })}</p>}

      <h3>{s('inbox.matches')}</h3>
      {!item.candidates.length && <p className="tools-muted">{s('inbox.noMatches')}</p>}
      <ul className="tools-list">
        {item.candidates.map((c, i) => (
          <li key={i} className={picked === c ? 'tools-picked' : undefined}>
            <strong>{c.title}</strong> {c.authors?.join(', ')} <span className="tools-muted">{[c.publisher, c.publishedDate, c.provider].filter(Boolean).join(' · ')}</span>{' '}
            <button onClick={() => use(c)}>{s('inbox.useMatch')}</button>
          </li>
        ))}
      </ul>
      <button onClick={() => action.run(async () => (await api(`/inbox/${id}/match`, 'POST'), reload()))} disabled={action.busy}>
        {s('inbox.findMatches')}
      </button>
      <Notice message={action.message} />
      <div className="tools-actions">
        <button
          className="tools-primary"
          disabled={action.busy || !form.title.trim() || !form.libraryId}
          onClick={() =>
            action.run(async () => {
              await api(`/inbox/${id}/accept`, 'POST', {
                libraryId: form.libraryId,
                title: form.title,
                authors: splitNames(form.authors),
                series: form.series || undefined,
                position: form.position || undefined,
                isbn: form.isbn || undefined,
                candidate: picked ?? undefined,
                move: form.move
              })
              onClose(true)
            })
          }
        >
          {s('inbox.accept')}
        </button>
        <button disabled={action.busy} onClick={() => action.run(async () => (await api(`/inbox/${id}/reject`, 'POST'), onClose(true)))}>
          {s('inbox.reject')}
        </button>
        <button onClick={() => onClose(false)}>{s('common.cancel')}</button>
      </div>
    </div>
  )
}

function RenameTools() {
  const { data } = useLoad(() => api<{ default: string; tokens: string[]; libraries: LibraryOption[] }>('/rename/template'))
  const history = useLoad(() => api<{ batches: Batch[] }>('/rename/history'))
  const [libraryId, setLibraryId] = useState('')
  const [template, setTemplate] = useState('')
  const [plan, setPlan] = useState<{ moves: Move[]; total: number; unchanged: number; conflicts: number } | null>(null)
  const action = useAction()

  useEffect(() => {
    const first = data?.libraries.find((l) => l.type !== 'physical')
    if (first && !libraryId) {
      setLibraryId(first.id)
      setTemplate(first.template)
    }
  }, [data, libraryId])

  if (!data) return null
  const applied = history.data?.batches.find((b) => b.status === 'applied')
  return (
    <Section title={s('rename.title')}>
      <div className="tools-grid">
        <label>
          {s('common.library')}
          <select
            value={libraryId}
            onChange={(e) => {
              setLibraryId(e.target.value)
              setTemplate(data.libraries.find((l) => l.id === e.target.value)?.template ?? data.default)
              setPlan(null)
            }}
          >
            {data.libraries
              .filter((l) => l.type !== 'physical')
              .map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
          </select>
        </label>
        <label>
          {s('rename.template')}
          <input value={template} onChange={(e) => (setTemplate(e.target.value), setPlan(null))} aria-describedby="template-help" />
        </label>
      </div>
      <p id="template-help" className="tools-help">
        {s('rename.templateHelp', { tokens: data.tokens.map((t) => `{${t}}`).join(' ') })}
      </p>
      <div className="tools-actions">
        <button disabled={action.busy || !libraryId} onClick={() => action.run(async () => setPlan(await api('/rename/preview', 'POST', { libraryId, template, limit: 200 })))}>
          {s('rename.preview')}
        </button>
        {plan && plan.total - plan.conflicts > 0 && (
          <button
            className="tools-primary"
            disabled={action.busy}
            onClick={() =>
              action.run(async () => {
                const { jobId } = await api<{ jobId: string }>('/rename/apply', 'POST', { libraryId, template })
                const job = await waitForJob(jobId)
                setPlan(null)
                history.reload()
                if (job.status !== 'done') throw new Error(job.error ?? job.status)
                return s('common.done')
              })
            }
          >
            {action.busy ? s('rename.applying') : s('rename.apply', { count: plan.total - plan.conflicts })}
          </button>
        )}
      </div>
      <Notice message={action.message} />
      {plan && (
        <>
          <p>{s('rename.summary', { moves: plan.total, unchanged: plan.unchanged, conflicts: plan.conflicts })}</p>
          <table className="tools-table">
            <thead>
              <tr>
                <th scope="col">{s('common.title')}</th>
                <th scope="col">{s('rename.from')}</th>
                <th scope="col">{s('rename.to')}</th>
              </tr>
            </thead>
            <tbody>
              {plan.moves.slice(0, 50).map((m) => (
                <tr key={m.fromFolder + m.title} className={m.conflict ? 'tools-error' : undefined}>
                  <td>{m.title}</td>
                  <td>{m.fromFolder}</td>
                  <td>{m.conflict ?? m.toFolder}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {plan.total > 50 && <p className="tools-muted">{s('rename.more', { count: plan.total - 50 })}</p>}
        </>
      )}

      <h3>{s('rename.history')}</h3>
      {!history.data?.batches.length && <p className="tools-muted">{s('rename.noHistory')}</p>}
      <ol className="tools-list">
        {history.data?.batches.map((b) => (
          <li key={b.id}>
            {b.label} <span className="tools-muted">· {new Date(b.createdAt).toLocaleString()}</span>
            {b.status === 'undone' && <span className="tools-muted"> · {s('rename.undone')}</span>}
          </li>
        ))}
      </ol>
      {applied && (
        <button disabled={action.busy} onClick={() => action.run(async () => (await api('/rename/undo', 'POST', { batchId: applied.id }), history.reload(), s('rename.undone')))}>
          {s('rename.undo')}: {applied.label}
        </button>
      )}
    </Section>
  )
}

function CalibreImport() {
  const { data } = useLoad(() => api<{ libraries: LibraryOption[] }>('/rename/template'))
  const [folder, setFolder] = useState('')
  const [libraryId, setLibraryId] = useState('')
  const action = useAction()
  const choices = data?.libraries.filter((l) => l.type === 'books' || l.type === 'comics' || l.type === 'audiobooks') ?? []
  return (
    <Section title={s('calibre.title')}>
      <p className="tools-help">{s('calibre.help')}</p>
      <div className="tools-grid">
        <label>
          {s('calibre.folder')}
          <input value={folder} onChange={(e) => setFolder(e.target.value)} />
        </label>
        <label>
          {s('common.library')}
          <select value={libraryId || choices[0]?.id || ''} onChange={(e) => setLibraryId(e.target.value)}>
            {choices.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <button
        disabled={action.busy || !folder.trim()}
        onClick={() =>
          action.run(async () => {
            const { jobId } = await api<{ jobId: string }>('/calibre/import', 'POST', { folder: folder.trim(), libraryId: libraryId || choices[0]?.id })
            const job = await waitForJob<{ report?: Record<string, number> }>(jobId)
            if (job.status !== 'done' || !job.state.report) throw new Error(job.error ?? job.status)
            return s('calibre.report', job.state.report)
          })
        }
      >
        {action.busy ? s('calibre.importing') : s('calibre.import')}
      </button>
      <Notice message={action.message} />
    </Section>
  )
}

export function InboxPage() {
  const { data, error, reload } = useLoad(() => api<{ folder: string | null; items: Item[] }>('/inbox'))
  const [folder, setFolder] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const action = useAction()

  return (
    <RequireSignIn>
      <div className="tools-row">
        <label>
          {s('inbox.folder')}
          <input value={folder ?? data?.folder ?? ''} onChange={(e) => setFolder(e.target.value)} aria-describedby="inbox-help" />
        </label>
        <button disabled={action.busy || folder === null} onClick={() => action.run(async () => (await api('/inbox/folder', 'PUT', { folder }), setFolder(null), reload()))}>
          {s('common.save')}
        </button>
        <button
          disabled={action.busy || !data?.folder}
          onClick={() =>
            action.run(async () => {
              const { jobId } = await api<{ jobId: string }>('/inbox/scan', 'POST')
              const job = await waitForJob(jobId)
              reload()
              if (job.status !== 'done') throw new Error(job.error ?? job.status)
            })
          }
        >
          {action.busy ? s('inbox.scanning') : s('inbox.scan')}
        </button>
      </div>
      <p id="inbox-help" className="tools-help">
        {s('inbox.folderHelp')}
      </p>
      {/* The scan that picks new files up runs just after; the list is read again once it had a moment. */}
      {data?.folder && <AddBooksSection key={data.folder} onAdded={() => setTimeout(reload, 2500)} />}
      {error && <p role="alert">{error}</p>}
      <Notice message={action.message} />
      {data && !data.items.length && <p>{s('inbox.empty')}</p>}
      <ul className="tools-list">
        {data?.items.map((i) => (
          <li key={i.id} className="tools-item">
            <div>
              <strong>{i.detected.title}</strong> {i.detected.authors.join(', ')}
              <div className="tools-muted">
                {i.format} · {i.path}
              </div>
            </div>
            <button onClick={() => setOpen(i.id)}>{s('inbox.review')}</button>
          </li>
        ))}
      </ul>
      {open && (
        <ReviewSheet
          id={open}
          onClose={(changed) => {
            setOpen(null)
            if (changed) reload()
          }}
        />
      )}
      <RenameTools />
      <CalibreImport />
    </RequireSignIn>
  )
}
