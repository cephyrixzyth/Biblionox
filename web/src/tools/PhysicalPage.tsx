import { CopyDetails, type CopyFields } from './CopyDetails'
import { PrintProgress, PrintWishlist } from './PrintProgress'
import { useEffect, useState } from 'react'
import { storedUser } from '../session'
import { Spending } from './Spending'
import '../journal/own.css'
import { api, download, openHtml } from './api'
import { Scanner } from './Scanner'
import { ScanMany } from './ScanMany'
import { ShelfPhoto } from './ShelfPhoto'
import { rt } from '../lib/readingText'
import { Stocktake } from './Stocktake'
import { splitNames } from '../lib/names'
import { s } from './strings'
import { Notice, RequireSignIn, Section, useAction, useLoad } from './ui'

interface Room {
  id: string
  name: string
  shelves: { id: string; name: string }[]
}
interface Loan {
  id: string
  borrower: string
  contact: string | null
  outAt: string
  dueAt: string | null
  returnedAt: string | null
  title?: string
}
interface Copy {
  id: string
  workId: string
  title: string
  isbn: string | null
  shelfId: string | null
  room: string | null
  shelf: string | null
  condition: string | null
  loan: Loan | null
}
interface Candidate {
  title: string
  authors?: string[]
  publisher?: string
  publishedDate?: string
  provider: string
}
interface Lookup {
  code: { kind: 'isbn' | 'copy' | 'other'; value: string }
  existing: { workId: string; title: string; format: string; physicalCopies: number }[]
  candidates: Candidate[]
  copy?: Copy
}

/** The copy id in a scanned label link, when the page was opened from one. */
export function copyFromLocation(loc: { pathname: string; hash: string } = window.location): string | null {
  const m = /\/copy\/([0-9a-f-]{36})/i.exec(`${loc.pathname} ${loc.hash}`)
  return m ? m[1] : null
}

const due = (l: Loan) => (l.dueAt ? new Date(l.dueAt) : null)

function CopyCard({ id, rooms, onChange }: { id: string; rooms: Room[]; onChange: () => void }) {
  const { data, reload } = useLoad(() => api<Copy & CopyFields & { history: Loan[] }>(`/physical/copies/${id}`), [id])
  const [lend, setLend] = useState({ borrower: '', contact: '', dueAt: '' })
  const action = useAction()
  if (!data) return null
  const done = () => (reload(), onChange())
  return (
    <article className="tools-card" aria-label={s('physical.copy', { title: data.title })}>
      <h3>{s('physical.copy', { title: data.title })}</h3>
      <p>{s('physical.where', { place: [data.room, data.shelf].filter(Boolean).join(' · ') || s('physical.noShelf') })}</p>
      <label>
        {s('physical.move')}
        <select value={data.shelfId ?? ''} onChange={(e) => action.run(async () => (await api(`/physical/copies/${id}`, 'PATCH', { shelfId: e.target.value || null }), done()))}>
          <option value="">{s('physical.noShelf')}</option>
          {rooms.flatMap((r) =>
            r.shelves.map((sh) => (
              <option key={sh.id} value={sh.id}>
                {r.name} · {sh.name}
              </option>
            ))
          )}
        </select>
      </label>
      {data.loan ? (
        <p>
          {s('physical.lentTo', { who: data.loan.borrower })}
          {due(data.loan) && ` · ${s('physical.due', { date: due(data.loan)!.toLocaleDateString() })}`}{' '}
          <button onClick={() => action.run(async () => (await api(`/physical/loans/${data.loan!.id}/return`, 'POST'), done()))}>{s('physical.return')}</button>
        </p>
      ) : (
        <form
          className="tools-grid"
          onSubmit={(e) => {
            e.preventDefault()
            void action.run(async () => {
              await api(`/physical/copies/${id}/lend`, 'POST', { ...lend, dueAt: lend.dueAt || undefined })
              setLend({ borrower: '', contact: '', dueAt: '' })
              done()
            })
          }}
        >
          <label>
            {s('physical.borrower')}
            <input value={lend.borrower} onChange={(e) => setLend({ ...lend, borrower: e.target.value })} required />
          </label>
          <label>
            {s('physical.contact')}
            <input value={lend.contact} onChange={(e) => setLend({ ...lend, contact: e.target.value })} />
          </label>
          <label>
            {s('physical.dueDate')}
            <input type="date" value={lend.dueAt} onChange={(e) => setLend({ ...lend, dueAt: e.target.value })} />
          </label>
          <button type="submit" disabled={action.busy}>
            {s('physical.lend')}
          </button>
        </form>
      )}
      <button onClick={() => action.run(() => openHtml('/physical/labels', { copyIds: [id] }))}>{s('physical.labels')}</button>
      <Notice message={action.message} />
      <CopyDetails id={id} copy={data} />
      <h4>{s('print.title')}</h4>
      <PrintProgress holdingId={id} />
    </article>
  )
}

interface PhysicalCsvRow {
  row: number
  id: string
  title: string
  status: 'ready' | 'existing' | 'added' | 'error'
  problem?: string
}

function PhysicalCsv({ onApplied }: { onApplied: () => void }) {
  const action = useAction()
  const [draft, setDraft] = useState<{ csv: string; rows: PhysicalCsvRow[] } | null>(null)
  const [selected, setSelected] = useState<number[]>([])
  const admin = storedUser()?.role === 'admin'
  return (
    <Section title={s('physical.csvTitle')}>
      <button disabled={action.busy} onClick={() => action.run(() => download('/physical/csv', 'physical-books.csv'))}>{s('physical.csvExport')}</button>
      {admin && <label className="file-field">{s('physical.csvImport')} <input type="file" accept=".csv,text/csv" disabled={action.busy} onChange={(event) => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (!file) return
        setDraft(null)
        void action.run(async () => {
          if (file.size > 500_000) throw new Error(s('physical.csvSize'))
          const csv = await file.text()
          const { rows } = await api<{ rows: PhysicalCsvRow[] }>('/physical/csv/preview', 'POST', { csv })
          setDraft({ csv, rows })
          setSelected(rows.filter((row) => row.status === 'ready').map((row) => row.row))
        })
      }} /></label>}
      {draft && (
        <>
          <ol className="tools-list">
            {draft.rows.map((row) => (
              <li key={row.row}>
                <label>
                  <input type="checkbox" disabled={row.status !== 'ready' || action.busy} checked={selected.includes(row.row)} onChange={(event) => {
                    const checked = event.target.checked
                    setSelected((prior) => checked ? [...prior, row.row] : prior.filter((n) => n !== row.row))
                  }} />
                  {row.title || row.id} · {row.problem || s(`physical.csvStatus.${row.status}`)}
                </label>
              </li>
            ))}
          </ol>
          <button disabled={action.busy || !selected.length} onClick={() => action.run(async () => {
            const { rows } = await api<{ rows: PhysicalCsvRow[] }>('/physical/csv', 'POST', { csv: draft.csv, selection: selected })
            const results = new Map(rows.map((row) => [row.row, row]))
            setDraft({ ...draft, rows: draft.rows.map((row) => ({ ...row, ...results.get(row.row) })) })
            setSelected([])
            onApplied()
          })}>{s('physical.csvApply')}</button>
        </>
      )}
      <Notice message={action.message} />
    </Section>
  )
}

export function PhysicalPage() {
  const rooms = useLoad(() => api<{ rooms: Room[]; counts: Record<string, number> }>('/physical/rooms'))
  const loans = useLoad(() => api<{ loans: (Loan & { holdingId: string })[] }>('/physical/loans?status=open'))
  const [lookup, setLookup] = useState<Lookup | null>(null)
  const [copyId, setCopyId] = useState<string | null>(() => copyFromLocation())
  const [shelfId, setShelfId] = useState('')
  const [manual, setManual] = useState({ title: '', authors: '' })
  const [newRoom, setNewRoom] = useState('')
  const [newShelf, setNewShelf] = useState<Record<string, string>>({})
  const action = useAction()
  const [many, setMany] = useState(false)
  const [checking, setChecking] = useState('')

  useEffect(() => {
    const on = () => setCopyId((c) => copyFromLocation() ?? c)
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])

  const roomList = rooms.data?.rooms ?? []
  const refresh = () => (rooms.reload(), loans.reload())

  const scanned = (code: string) =>
    action.run(async () => {
      const r = await api<Lookup>('/physical/lookup', 'POST', { code })
      if (r.code.kind === 'copy') {
        setLookup(null)
        setCopyId(r.code.value)
        return
      }
      setCopyId(null)
      setLookup(r)
      if (r.code.kind !== 'isbn') return s('physical.notIsbn')
    })

  const add = (body: Record<string, unknown>) =>
    action.run(async () => {
      const r = await api<{ holdingId: string }>('/physical/copies', 'POST', { ...body, shelfId: shelfId || null })
      setLookup(null)
      setManual({ title: '', authors: '' })
      setCopyId(r.holdingId)
      refresh()
      return s('physical.added', { title: String(body.title ?? (body.candidate as Candidate | undefined)?.title ?? lookup?.existing[0]?.title ?? '') })
    })

  return (
    <RequireSignIn>
      <label className="scan-many-shelf">
        <input type="checkbox" checked={many} onChange={(e) => (setMany(e.target.checked), setLookup(null), setCopyId(null))} />
        {s('scanMany.title')}
      </label>
      {many ? (
        <>
          <label className="scan-many-shelf">
            {s('scanMany.shelf')}
            <select value={shelfId} onChange={(e) => setShelfId(e.target.value)}>
              <option value="">{s('physical.noShelf')}</option>
              {roomList.flatMap((r) =>
                r.shelves.map((sh) => (
                  <option key={sh.id} value={sh.id}>
                    {r.name} · {sh.name}
                  </option>
                ))
              )}
            </select>
          </label>
          <ScanMany shelfId={shelfId} onChanged={refresh} onByHand={(code) => (setMany(false), void scanned(code))} />
          <ShelfPhoto shelfId={shelfId} onChanged={refresh} />
        </>
      ) : (
        <Scanner onCode={scanned} busy={action.busy} />
      )}
      <Notice message={action.message} />
      <PhysicalCsv onApplied={refresh} />

      {lookup && (
        <article className="tools-card">
          {lookup.existing.length > 0 && <p>{s('physical.alreadyOwn', { list: lookup.existing.map((e) => `${e.title} (${e.format}, ${e.physicalCopies})`).join('; ') })}</p>}
          <label>
            {s('physical.shelf')}
            <select value={shelfId} onChange={(e) => setShelfId(e.target.value)}>
              <option value="">{s('physical.noShelf')}</option>
              {roomList.flatMap((r) =>
                r.shelves.map((sh) => (
                  <option key={sh.id} value={sh.id}>
                    {r.name} · {sh.name}
                  </option>
                ))
              )}
            </select>
          </label>
          {lookup.code.kind === 'isbn' && lookup.existing.length > 0 && (
            <button className="primary" disabled={action.busy} onClick={() => add({ isbn: lookup.code.value })}>
              {s('physical.add')}
            </button>
          )}
          {lookup.candidates.length > 0 && (
            <>
              <h3>{s('physical.pickMatch')}</h3>
              <ul className="tools-list">
                {lookup.candidates.map((c, i) => (
                  <li key={i}>
                    <strong>{c.title}</strong> {c.authors?.join(', ')} <span className="tools-muted">{[c.publisher, c.publishedDate].filter(Boolean).join(' · ')}</span>{' '}
                    <button disabled={action.busy} onClick={() => add({ isbn: lookup.code.kind === 'isbn' ? lookup.code.value : undefined, candidate: c })}>
                      {s('physical.add')}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          <h3>{s('physical.manual')}</h3>
          <form
            className="tools-grid"
            onSubmit={(e) => {
              e.preventDefault()
              void add({
                isbn: lookup.code.kind === 'isbn' ? lookup.code.value : undefined,
                title: manual.title,
                authors: splitNames(manual.authors)
              })
            }}
          >
            <label>
              {s('common.title')}
              <input value={manual.title} onChange={(e) => setManual({ ...manual, title: e.target.value })} required />
            </label>
            <label>
              {s('common.authors')}
              <input value={manual.authors} onChange={(e) => setManual({ ...manual, authors: e.target.value })} />
            </label>
            <button type="submit" disabled={action.busy}>
              {s('physical.add')}
            </button>
          </form>
        </article>
      )}

      {copyId && <CopyCard key={copyId} id={copyId} rooms={roomList} onChange={refresh} />}

      <Section title={rt('check.title')}>
        <p className="tools-muted">{rt('check.help')}</p>
        <label className="scan-many-shelf">
          {rt('check.pick')}
          <select value={checking} onChange={(e) => setChecking(e.target.value)}>
            <option value="">{rt('check.none')}</option>
            {roomList.flatMap((r) =>
              r.shelves.map((sh) => (
                <option key={sh.id} value={sh.id}>
                  {r.name} · {sh.name}
                </option>
              ))
            )}
          </select>
        </label>
        {checking && <Stocktake key={checking} shelfId={checking} onChanged={refresh} />}
      </Section>
      <Section title={s('wish.title')}>
        <PrintWishlist />
      </Section>
      <Section title={s('physical.loans')}>
        {!loans.data?.loans.length && <p className="tools-muted">{s('physical.noLoans')}</p>}
        <ul className="tools-list">
          {loans.data?.loans.map((l) => {
            const d = due(l)
            const late = d && d < new Date()
            return (
              <li key={l.id} className={late ? 'tools-warning' : undefined}>
                <button className="tools-link" onClick={() => setCopyId(l.holdingId)}>
                  {l.title}
                </button>{' '}
                · {s('physical.lentTo', { who: l.borrower })}
                {d && ` · ${late ? s('physical.overdue') : s('physical.due', { date: d.toLocaleDateString() })}`}{' '}
                <button onClick={() => action.run(async () => (await api(`/physical/loans/${l.id}/return`, 'POST'), refresh()))}>{s('physical.return')}</button>
              </li>
            )
          })}
        </ul>
      </Section>

      <Section title={s('physical.rooms')}>
        {roomList.map((r) => (
          <div key={r.id} className="tools-room">
            <h3>{r.name}</h3>
            <ul className="tools-list">
              {r.shelves.map((sh) => (
                <li key={sh.id}>
                  {sh.name} <span className="tools-muted">· {s('physical.copies', { count: rooms.data?.counts[sh.id] ?? 0 })}</span>{' '}
                  <button onClick={() => action.run(() => openHtml('/physical/labels', { shelfId: sh.id }))}>{s('physical.labels')}</button>
                </li>
              ))}
            </ul>
            <form
              className="tools-row"
              onSubmit={(e) => {
                e.preventDefault()
                void action.run(async () => {
                  await api(`/physical/rooms/${r.id}/shelves`, 'POST', { name: newShelf[r.id], position: r.shelves.length })
                  setNewShelf({ ...newShelf, [r.id]: '' })
                  rooms.reload()
                })
              }}
            >
              <label>
                {s('physical.newShelf', { room: r.name })}
                <input value={newShelf[r.id] ?? ''} onChange={(e) => setNewShelf({ ...newShelf, [r.id]: e.target.value })} required />
              </label>
              <button type="submit">{s('physical.addShelf')}</button>
            </form>
          </div>
        ))}
        <form
          className="tools-row"
          onSubmit={(e) => {
            e.preventDefault()
            void action.run(async () => {
              await api('/physical/rooms', 'POST', { name: newRoom, position: roomList.length })
              setNewRoom('')
              rooms.reload()
            })
          }}
        >
          <label>
            {s('physical.newRoom')}
            <input value={newRoom} onChange={(e) => setNewRoom(e.target.value)} required />
          </label>
          <button type="submit">{s('physical.addRoom')}</button>
        </form>
      </Section>
      <Spending />
    </RequireSignIn>
  )
}
