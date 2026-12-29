import { useEffect, useRef, useState } from 'react'
import { useApp } from '../context'
import { splitNames } from '../lib/names'
import { sp } from '../lib/shelfPhotoText'
import { readingFeatures } from '../readers/LookupPanel'
import { href } from '../router'
import { api, upload } from './api'
import { redraw } from './PrintProgress'
import './shelf-photo.css'

interface Seen {
  title: string
  authors: string[]
  existing: { workId: string; title: string; copies: number } | null
}
interface Row {
  key: number
  on: boolean
  title: string
  authors: string
  existing: Seen['existing']
  state: 'new' | 'added' | 'failed'
  problem?: string
}

/** Print books added from one photo of a shelf: the AI service reads the spines, the person says which are right. */
export function ShelfPhoto({ shelfId, onChanged }: { shelfId: string; onChanged: () => void }) {
  const { client } = useApp()
  const [able, setAble] = useState(false)
  const [rows, setRows] = useState<Row[] | null>(null)
  const [busy, setBusy] = useState<'reading' | 'adding' | null>(null)
  const [message, setMessage] = useState<{ text: string; bad?: boolean } | null>(null)
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    void readingFeatures(client).then((f) => here.current && setAble(!!f?.guide))
    return () => {
      here.current = false
    }
  }, [client])
  if (!able) return null

  const change = (key: number, patch: Partial<Row>) => setRows((list) => list!.map((r) => (r.key === key ? { ...r, ...patch } : r)))

  async function read(file: File) {
    setBusy('reading')
    setMessage(null)
    setRows(null)
    try {
      const { books } = await upload<{ books: Seen[] }>('/physical/shelf-photo', await redraw(file, 2000))
      if (!here.current) return
      setRows(books.map((b, key) => ({ key, on: !b.existing?.copies, title: b.title, authors: b.authors.join(', '), existing: b.existing, state: 'new' })))
      setMessage(books.length ? null : { text: sp('none') })
    } catch (e) {
      if (here.current) setMessage({ text: (e as Error).message, bad: true })
    }
    setBusy(null)
  }

  async function add() {
    setBusy('adding')
    let added = 0
    // One after another, so two copies of one book become one book with two copies.
    for (const row of rows!.filter((r) => r.on && r.state !== 'added' && r.title.trim())) {
      try {
        const input = row.existing ? { workId: row.existing.workId } : { title: row.title.trim(), authors: splitNames(row.authors) }
        await api('/physical/copies', 'POST', { ...input, shelfId: shelfId || null })
        added++
        if (here.current) change(row.key, { state: 'added', on: false, problem: undefined })
      } catch (e) {
        if (here.current) change(row.key, { state: 'failed', problem: (e as Error).message })
      }
    }
    if (added) onChanged()
    if (!here.current) return
    setMessage({ text: sp('added', { count: added }) })
    setBusy(null)
  }

  const chosen = rows?.filter((r) => r.on && r.state !== 'added' && r.title.trim()).length ?? 0
  return (
    <div className="shelf-photo">
      <label>
        {sp('choose')}
        <input
          type="file"
          accept="image/*"
          disabled={!!busy}
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (file) void read(file)
          }}
        />
      </label>
      <p className="tools-muted">{sp('help')}</p>
      <p role="status" className={message?.bad ? 'tools-error' : undefined}>
        {busy === 'reading' ? sp('reading') : message?.text}
      </p>
      {!!rows?.length && (
        <>
          <ul className="shelf-photo-found" aria-label={sp('found')}>
            {rows.map((row) => (
              <li key={row.key}>
                <input type="checkbox" checked={row.on} disabled={!!busy || row.state === 'added'} aria-label={sp('add.named', { title: row.title })} onChange={(e) => change(row.key, { on: e.target.checked })} />
                <input value={row.title} disabled={!!busy || row.state === 'added'} aria-label={sp('title')} onChange={(e) => change(row.key, { title: e.target.value, existing: null })} />
                {/* A title put right by hand is no longer the book it was matched with. */}
                <input value={row.authors} disabled={!!busy || row.state === 'added' || !!row.existing} aria-label={sp('authors')} placeholder={sp('authors')} onChange={(e) => change(row.key, { authors: e.target.value })} />
                <span className="tools-muted">
                  {row.state === 'added'
                    ? sp('row.added')
                    : row.problem ?? (row.existing && <a href={href.work(row.existing.workId)}>{row.existing.copies ? sp('row.copies', { count: row.existing.copies }) : sp('row.here')}</a>)}
                </span>
              </li>
            ))}
          </ul>
          <button type="button" className="tools-primary" disabled={!!busy || !chosen} onClick={() => void add()}>
            {busy === 'adding' ? sp('adding') : sp('add', { count: chosen })}
          </button>
        </>
      )}
    </div>
  )
}
