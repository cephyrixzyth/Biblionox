import { useState } from 'react'
import { api } from '../tools/api'
import { Notice, Section, useAction } from '../tools/ui'
import { a, FORMATS, type AcquireKey, type Format } from './strings'
import './reading-list.css'

interface Row {
  key: string
  line: string
  status: 'found' | 'here' | 'wanted' | 'added' | 'notfound' | 'unchecked'
  title?: string
  authors?: string[]
}

/** A pasted or uploaded list of books: shown first, then the picked ones join the wanted list. */
export function ReadingList({ onAdded }: { onAdded: () => void }) {
  const [text, setText] = useState('')
  const [format, setFormat] = useState<Format>('ebook')
  const [preview, setPreview] = useState<{ rows: Row[]; skipped: number } | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const action = useAction()
  const check = () =>
    action.run(async () => {
      const r = await api<{ rows: Row[]; skipped: number }>('/acquisition/reading-list/preview', 'POST', { text, format })
      setPreview(r)
      setPicked(new Set(r.rows.filter((x) => x.status === 'found').map((x) => x.key)))
    })
  // A changed list or format makes the preview out of date.
  const change = (fn: () => void) => {
    fn()
    setPreview(null)
  }
  const unchecked = preview?.rows.filter((r) => r.status === 'unchecked').length ?? 0
  return (
    <Section title={a('list.title')}>
      <form
        className="reading-list"
        onSubmit={(e) => {
          e.preventDefault()
          void check()
        }}
      >
        <p className="tools-help">{a('list.help')}</p>
        <label>
          {a('list.text')}
          <textarea rows={6} value={text} onChange={(e) => change(() => setText(e.target.value))} />
        </label>
        <label>
          {a('list.file')}
          <input
            type="file"
            accept=".txt,.csv,text/plain,text/csv"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) void file.text().then((t) => change(() => setText(t)))
            }}
          />
        </label>
        <label>
          {a('list.format')}
          <select value={format} onChange={(e) => change(() => setFormat(e.target.value as Format))}>
            {FORMATS.map((f) => (
              <option key={f} value={f}>
                {a(`format.${f}` as AcquireKey)}
              </option>
            ))}
          </select>
        </label>
        <button className="tools-primary" disabled={action.busy || !text.trim()}>
          {a('list.preview')}
        </button>
      </form>
      <Notice message={action.message} />
      {preview && (
        <>
          {!preview.rows.length && <p role="status">{a('list.empty')}</p>}
          {preview.skipped > 0 && <p className="tools-muted">{a('list.skipped', { count: preview.skipped })}</p>}
          <ul className="tools-list">
            {preview.rows.map((r) => {
              const name = [r.title ?? r.line, r.authors?.join(', ')].filter(Boolean).join(' · ')
              return (
                <li key={r.key} className="reading-list-row">
                  <label>
                    <input
                      type="checkbox"
                      disabled={r.status !== 'found'}
                      checked={picked.has(r.key)}
                      onChange={(e) => setPicked((cur) => new Set(e.target.checked ? [...cur, r.key] : [...cur].filter((k) => k !== r.key)))}
                    />
                    <span>
                      <strong>{name}</strong>
                      <span className="tools-muted"> {a(`list.status.${r.status}` as AcquireKey)}</span>
                    </span>
                  </label>
                </li>
              )
            })}
          </ul>
          <div className="tools-actions">
            {unchecked > 0 && (
              <button disabled={action.busy} onClick={() => void check()}>
                {a('list.checkMore', { count: unchecked })}
              </button>
            )}
            <button
              className="tools-primary"
              disabled={action.busy || !picked.size}
              onClick={() =>
                action.run(async () => {
                  const r = await api<{ added: number }>('/acquisition/reading-list/add', 'POST', { keys: [...picked] })
                  setPreview(null)
                  setText('')
                  onAdded()
                  return a('list.added', { count: r.added })
                })
              }
            >
              {a('list.add', { count: picked.size })}
            </button>
          </div>
        </>
      )}
    </Section>
  )
}
