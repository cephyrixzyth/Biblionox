import { useState } from 'react'
import { api, download, upload } from './api'
import { s } from './strings'
import { Notice, RequireSignIn, Section, useAction, useLoad } from './ui'

interface Annotation {
  id: string
  workId: string | null
  workTitle: string | null
  bookTitle: string | null
  bookAuthor: string | null
  kind: string
  text: string | null
  note: string | null
  chapter: string | null
  locator: string | null
  source: string
  createdAt: string
}

const SOURCES = ['app', 'kindle-clippings', 'kobo', 'koreader'] as const

export function AnnotationsPage() {
  const [q, setQ] = useState('')
  const [source, setSource] = useState('')
  const params = new URLSearchParams({ ...(q ? { q } : {}), ...(source ? { source } : {}) })
  const { data, error, reload } = useLoad(() => api<{ annotations: Annotation[] }>(`/annotations?${params}`), [q, source])
  const action = useAction()
  const [importSource, setImportSource] = useState<'kindle' | 'kobo' | 'koreader'>('kindle')

  const books = new Map<string, Annotation[]>()
  for (const a of data?.annotations ?? []) {
    const title = a.workTitle ?? a.bookTitle ?? '?'
    books.set(title, [...(books.get(title) ?? []), a])
  }

  return (
    <RequireSignIn>
      <div className="tools-row">
        <label>
          {s('annotations.search')}
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <label>
          {s('annotations.source')}
          <select value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="">{s('annotations.anySource')}</option>
            {SOURCES.map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error && <p role="alert">{error}</p>}
      {data && !data.annotations.length && <p>{s('annotations.empty')}</p>}
      {[...books.entries()].map(([title, items]) => (
        <article key={title} className="tools-book">
          <h3>{title}</h3>
          <ul className="tools-list">
            {items.map((a) => (
              <li key={a.id} className="tools-annotation">
                {a.text && <blockquote>{a.text}</blockquote>}
                {a.note && <p>{s('annotations.note', { note: a.note })}</p>}
                <p className="tools-muted">
                  {[a.chapter, a.locator, a.source, new Date(a.createdAt).toLocaleDateString()].filter(Boolean).join(' · ')}{' '}
                  <button className="tools-link" onClick={() => action.run(async () => (await api(`/annotations/${a.id}`, 'DELETE'), reload()))}>
                    {s('annotations.delete')}
                  </button>
                </p>
              </li>
            ))}
          </ul>
        </article>
      ))}

      <Section title={s('annotations.import')}>
        <div className="tools-row">
          <label>
            {s('annotations.importFrom')}
            <select value={importSource} onChange={(e) => setImportSource(e.target.value as typeof importSource)}>
              <option value="kindle">{s('annotations.kindle')}</option>
              <option value="kobo">{s('annotations.kobo')}</option>
              <option value="koreader">{s('annotations.koreader')}</option>
            </select>
          </label>
          <input
            type="file"
            aria-label={s('annotations.import')}
            disabled={action.busy}
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (!file) return
              void action.run(async () => {
                const r = await upload<{ read: number; created: number; updated: number; unlinkedBooks: string[] }>(`/annotations/import/${importSource}`, file)
                reload()
                return s('annotations.imported', {
                  read: r.read,
                  created: r.created,
                  updated: r.updated,
                  unlinked: r.unlinkedBooks.length ? s('annotations.unlinked', { list: r.unlinkedBooks.slice(0, 5).join(', ') }) : ''
                })
              })
              e.target.value = ''
            }}
          />
        </div>
        <Notice message={action.message} />
      </Section>

      <Section title={s('annotations.export')}>
        <div className="tools-row">
          <button onClick={() => action.run(() => download('/annotations/export/markdown', 'highlights.md'))}>{s('annotations.markdown')}</button>
          <button onClick={() => action.run(() => download('/annotations/export/readwise', 'highlights-readwise.csv'))}>{s('annotations.readwise')}</button>
        </div>
      </Section>
    </RequireSignIn>
  )
}
