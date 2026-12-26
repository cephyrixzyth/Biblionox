import { confirmRemove, confirmStep } from '../components/ask'
import { useEffect, useState } from 'react'
import { Cover } from '../components/WorkCard'
import { href } from '../router'
import { api } from './api'
import { s } from './strings'
import { Notice, RequireSignIn, useAction, useLoad } from './ui'

interface Copy {
  holdingId: string
  workId: string
  format: string
  fileType: string | null
  kind: string
  library: string | null
  folder: string | null
  files: number
  size: number
  durationSec: number | null
  readers: number
}

interface Book {
  id: string
  title: string
  subtitle: string | null
  authors: string[]
  isbn: string | null
  readers: number
}

interface Group {
  id: string
  reason: 'same-isbn' | 'same-title' | 'extra-copies'
  books: Book[]
  copies: Copy[]
  keep: string
  removeSuggested: string[]
}

interface Hidden {
  pathHash: string
  path: string
}

function size(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`
  if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} KB`
  return `${bytes} B`
}

function hours(sec: number | null): string | null {
  if (!sec) return null
  const h = Math.floor(sec / 3600)
  const m = Math.round((sec % 3600) / 60)
  return h ? `${h} h ${m} min` : `${m} min`
}

type Merge = { keep: string; workIds: string[]; removeHoldingIds: string[]; deleteFiles: boolean }
const merge = (body: Merge) => api<{ message: string; problems: string[] }>('/duplicates/merge', 'POST', body)

interface NameGroup {
  id: string
  kind: 'contributor' | 'series'
  members: { id: string; name: string; books: number }[]
  keep: string
}

type Tab = 'books' | 'authors' | 'series'

/** Books, authors and series that are in the library more than once. */
export function DuplicatesPage() {
  const [tab, setTab] = useState<Tab>('books')
  return (
    <RequireSignIn>
      <div className="tools-chips" role="group" aria-label={s('dupes.show')}>
        {(['books', 'authors', 'series'] as const).map((k) => (
          <button key={k} aria-pressed={tab === k} onClick={() => setTab(k)}>
            {s(`dupes.tab.${k}`)}
          </button>
        ))}
      </div>
      {tab === 'books' ? <DuplicateBooks /> : <DuplicateNames which={tab} />}
    </RequireSignIn>
  )
}

function DuplicateNames({ which }: { which: 'authors' | 'series' }) {
  const { data, error, reload } = useLoad(() => api<{ authors: NameGroup[]; series: NameGroup[] }>('/duplicates/names'))
  const action = useAction()
  const groups = data?.[which] ?? []
  return (
    <>
      <p className="tools-help">{s(which === 'authors' ? 'dupes.authorsHelp' : 'dupes.seriesHelp')}</p>
      {error && <p role="alert">{error}</p>}
      <Notice message={action.message} />
      {data && !groups.length && <p>{s('dupes.none')}</p>}
      <ul className="tools-list">
        {groups.map((g) => (
          <NameGroupItem key={g.id} group={g} busy={action.busy} run={action.run} done={reload} />
        ))}
      </ul>
    </>
  )
}

function NameGroupItem({ group: g, busy, run, done }: { group: NameGroup; busy: boolean; run: (fn: () => Promise<string | void>) => Promise<void>; done: () => void }) {
  const [keep, setKeep] = useState(g.keep)
  return (
    <li className="tools-card">
      <fieldset className="dupes-books">
        <legend>{s('dupes.keepName')}</legend>
        {g.members.map((m) => (
          <label key={m.id} className="tools-check">
            <input type="radio" name={`keep-${g.id}`} checked={keep === m.id} onChange={() => setKeep(m.id)} />
            <a href={href.person(g.kind === 'series' ? 'series' : 'authors', m.id)}>{m.name}</a>
            <span className="tools-muted">{s('dupes.books', { count: m.books })}</span>
          </label>
        ))}
      </fieldset>
      <div className="tools-actions">
        <button
          className="tools-primary"
          disabled={busy}
          onClick={() =>
            run(async () => {
              const r = await api<{ message: string }>('/duplicates/names/merge', 'POST', { kind: g.kind, keep, ids: g.members.map((m) => m.id) })
              done()
              return r.message
            })
          }
        >
          {s('dupes.mergeNames')}
        </button>
        <button
          disabled={busy}
          onClick={() =>
            run(async () => {
              const r = await api<{ message: string }>('/duplicates/ignore', 'POST', { id: g.id })
              done()
              return r.message
            })
          }
        >
          {s('dupes.notDuplicates')}
        </button>
      </div>
    </li>
  )
}

/** Books that are in the library more than once: merge them into one and take out extra copies. */
function DuplicateBooks() {
  const { data, error, reload } = useLoad(() => api<{ groups: Group[]; total: number; hidden: number; trashDays: number }>('/duplicates'))
  const action = useAction()
  const groups = data?.groups ?? []

  const mergeAll = () =>
    action.run(async () => {
      if (!(await confirmStep(s('dupes.allConfirm', { count: groups.length }), s('dupes.all')))) return
      let done = 0
      try {
        for (const g of groups) {
          await merge({ keep: g.keep, workIds: g.books.map((b) => b.id), removeHoldingIds: g.removeSuggested, deleteFiles: false })
          done++
        }
      } finally {
        // If one fails part-way, the list still drops the ones already merged.
        reload()
      }
      return s('dupes.allDone', { count: done })
    })

  return (
    <>
      <p className="tools-help">{s('dupes.help')}</p>
      {error && <p role="alert">{error}</p>}
      <Notice message={action.message} />
      {data && !groups.length && <p>{s('dupes.none')}</p>}
      {groups.length > 1 && (
        <div className="tools-actions">
          <span>{s('dupes.found', { count: data!.total })}</span>
          <button disabled={action.busy} onClick={mergeAll}>
            {s('dupes.all')}
          </button>
        </div>
      )}
      <ul className="tools-list">
        {groups.map((g) => (
          <DuplicateGroup key={g.id} group={g} trashDays={data!.trashDays} busy={action.busy} run={action.run} done={reload} />
        ))}
      </ul>
      {!!data?.hidden && <HiddenFiles count={data.hidden} />}
    </>
  )
}

function DuplicateGroup({
  group: g,
  trashDays,
  busy,
  run,
  done
}: {
  group: Group
  trashDays: number
  busy: boolean
  run: (fn: () => Promise<string | void>) => Promise<void>
  done: () => void
}) {
  const [keep, setKeep] = useState(g.keep)
  const [remove, setRemove] = useState(() => new Set(g.removeSuggested))
  const [trash, setTrash] = useState(false)
  useEffect(() => {
    setKeep(g.keep)
    setRemove(new Set(g.removeSuggested))
  }, [g.id])
  const many = g.books.length > 1
  const toggle = (id: string) =>
    setRemove((r) => {
      const next = new Set(r)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const label = many ? (remove.size ? s('dupes.mergeAndRemove', { count: remove.size }) : s('dupes.merge')) : s('dupes.removeCopies', { count: remove.size })

  return (
    <li className="tools-card dupes-group" aria-label={g.books[0].title}>
      <div className="tools-muted">{s(`dupes.reason.${g.reason}`)}</div>
      {many && (
        <fieldset className="dupes-books">
          <legend>{s('dupes.keepDetails')}</legend>
          {g.books.map((b) => (
            <label key={b.id} className="dupes-book">
              <input type="radio" name={`keep-${g.id}`} checked={keep === b.id} onChange={() => setKeep(b.id)} />
              <Cover work={{ id: b.id, title: b.title }} size="sm" />
              <span>
                <a href={href.work(b.id)}>{b.title}</a>
                {b.subtitle && <span className="tools-muted"> · {b.subtitle}</span>}
                <br />
                <span className="tools-muted">
                  {[b.authors.join(', ') || s('dupes.noAuthor'), b.isbn, b.readers ? s('dupes.readers', { count: b.readers }) : null].filter(Boolean).join(' · ')}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {!many && (
        <div>
          <a href={href.work(g.books[0].id)}>
            <strong>{g.books[0].title}</strong>
          </a>
          <span className="tools-muted"> · {g.books[0].authors.join(', ')}</span>
        </div>
      )}
      <table className="tools-table">
        <thead>
          <tr>
            <th>{s('dupes.remove')}</th>
            <th>{s('dupes.copy')}</th>
            <th>{s('dupes.where')}</th>
            <th>{s('dupes.size')}</th>
          </tr>
        </thead>
        <tbody>
          {g.copies.map((c) => (
            <tr key={c.holdingId}>
              <td>
                <input
                  type="checkbox"
                  aria-label={s('dupes.removeThis', { where: c.folder ?? c.library ?? c.format })}
                  checked={remove.has(c.holdingId)}
                  onChange={() => toggle(c.holdingId)}
                />
              </td>
              <td>
                {(c.fileType ?? c.format).toUpperCase()}
                {c.kind !== 'local' && <span className="tools-muted"> · {c.kind}</span>}
                {c.readers > 0 && <span className="tools-muted"> · {s('dupes.readers', { count: c.readers })}</span>}
              </td>
              <td>
                {c.library && <span className="tools-muted">{c.library}: </span>}
                {c.folder}
              </td>
              <td>{c.files ? [c.files > 1 ? s('dupes.files', { count: c.files }) : null, size(c.size), hours(c.durationSec)].filter(Boolean).join(' · ') : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {remove.size > 0 && (
        <label className="tools-check">
          <input type="checkbox" checked={trash} onChange={(e) => setTrash(e.target.checked)} />
          {trashDays ? s('dupes.trash', { days: trashDays }) : s('dupes.trashKeep')}
        </label>
      )}
      {remove.size > 0 && !trash && <p className="tools-help">{s('dupes.hiddenHelp')}</p>}
      <div className="tools-actions">
        <button
          className="tools-primary"
          disabled={busy || (!many && !remove.size) || remove.size >= g.copies.length}
          onClick={() =>
            run(async () => {
              if (trash && !(await confirmRemove(s('dupes.trashConfirm', { count: remove.size }), label))) return
              const r = await merge({ keep, workIds: g.books.map((b) => b.id), removeHoldingIds: [...remove], deleteFiles: trash })
              done()
              return [r.message, ...r.problems].join('. ')
            })
          }
        >
          {label}
        </button>
        <button
          disabled={busy}
          onClick={() =>
            run(async () => {
              const r = await api<{ message: string }>('/duplicates/ignore', 'POST', { id: g.id })
              done()
              return r.message
            })
          }
        >
          {s('dupes.notDuplicates')}
        </button>
      </div>
    </li>
  )
}

function HiddenFiles({ count }: { count: number }) {
  const [open, setOpen] = useState(false)
  const { data, reload } = useLoad(() => (open ? api<{ files: Hidden[] }>('/duplicates/hidden') : Promise.resolve(null)), [open])
  const action = useAction()
  return (
    <details className="tools-section" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>{s('dupes.hidden', { count })}</summary>
      <p className="tools-help">{s('dupes.hiddenList')}</p>
      <Notice message={action.message} />
      <ul className="tools-list">
        {data?.files.map((f) => (
          <li key={f.pathHash} className="tools-item">
            <span>{f.path}</span>
            <button
              disabled={action.busy}
              onClick={() =>
                action.run(async () => {
                  await api(`/duplicates/hidden/${f.pathHash}`, 'DELETE')
                  reload()
                  return s('dupes.unhidden')
                })
              }
            >
              {s('dupes.unhide')}
            </button>
          </li>
        ))}
      </ul>
    </details>
  )
}
