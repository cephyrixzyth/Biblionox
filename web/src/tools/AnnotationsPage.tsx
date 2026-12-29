import type { WorkDetail } from '@biblionox/api-client'
import { useState } from 'react'
import { t } from '../i18n'
import { pickFile } from '../readers/ReaderPage'
import { href, navigate } from '../router'
import { ShareHighlight } from '../share/ShareHighlight'
import { api, download, upload } from './api'
import { s } from './strings'
import { TopicEditor } from './TopicEditor'
import { Notice, RequireSignIn, Section, useAction, useLoad } from './ui'

export interface Annotation {
  id: string
  workId: string | null
  holdingId: string | null
  workTitle: string | null
  workAuthor: string | null
  bookTitle: string | null
  bookAuthor: string | null
  kind: string
  text: string | null
  note: string | null
  chapter: string | null
  locator: string | null
  source: string
  createdAt: string
  topics?: string[]
}

/** Places a reader can open at: a PDF or comic page, or a spot in an EPUB. */
export const canOpen = (a: Annotation) => !!a.workId && /^(page:\d+$|epubcfi\()/.test(a.locator ?? '')

/** Opens the book at the mark. A mark brought in from a device has no copy of its own, so the first one that can be read here is used. */
export async function openMark(a: Annotation) {
  let holdingId = a.holdingId
  if (!holdingId) {
    const work = await api<WorkDetail>(`/works/${a.workId}`)
    holdingId = work.editions.flatMap((e) => e.holdings).find((h) => h.files && pickFile(h.files))?.id ?? null
  }
  if (!holdingId) throw new Error(s('annotations.noCopy'))
  navigate(href.mark(a.workId!, holdingId, a.locator!, a.id))
}

const SOURCES = ['app', 'kindle-clippings', 'kobo', 'koreader'] as const

const sourceName = (source: string) => ((SOURCES as readonly string[]).includes(source) ? s(`annotations.from.${source as (typeof SOURCES)[number]}`) : source)

export function AnnotationsPage() {
  const [q, setQ] = useState('')
  const [source, setSource] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const params = new URLSearchParams({ ...(q ? { q } : {}), ...(source ? { source } : {}) })
  const { data, error, reload } = useLoad(() => api<{ annotations: Annotation[] }>(`/annotations?${params}`), [q, source])
  const action = useAction()
  const topics = useLoad(() => api<{ topics: { name: string }[] }>('/annotations/topics'))
  const topicNames = topics.data?.topics?.map((x) => x.name) ?? []
  const [importSource, setImportSource] = useState<'kindle' | 'kobo' | 'koreader'>('kindle')
  const selectionQuery = selected.length ? `?ids=${selected.join(',')}` : ''

  const books = new Map<string, Annotation[]>()
  for (const a of data?.annotations ?? []) {
    const title = a.workTitle ?? a.bookTitle ?? '?'
    books.set(title, [...(books.get(title) ?? []), a])
  }

  return (
    <RequireSignIn>
      <div className="toolbar">
        <input type="search" placeholder={s('annotations.search')} aria-label={s('annotations.search')} value={q} onChange={(e) => setQ(e.target.value)} />
        <label>
          {s('annotations.source')}
          <select value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="">{s('annotations.anySource')}</option>
            {SOURCES.map((x) => (
              <option key={x} value={x}>
                {s(`annotations.from.${x}`)}
              </option>
            ))}
          </select>
        </label>
        <a href={href.page('topics')}>{t('topics.browse')}</a>
      </div>
      {error && <p role="alert">{error}</p>}
      {data && !data.annotations.length && <p>{s('annotations.empty')}</p>}
      {[...books.entries()].map(([title, items]) => (
        <article key={title} className="tools-book">
          <h3>{title}</h3>
          <ul className="tools-list">
            {items.map((a) => (
              <li key={a.id} className="tools-annotation">
                <label>
                  <input type="checkbox" checked={selected.includes(a.id)}
                    disabled={!selected.includes(a.id) && selected.length >= 100}
                    onChange={(event) => {
                      const checked = event.target.checked
                      setSelected((ids) => checked ? [...ids, a.id] : ids.filter((id) => id !== a.id))
                    }} />
                  {s('annotations.select')}
                </label>
                {a.text && <blockquote>{a.text}</blockquote>}
                {a.note && <p>{s('annotations.note', { note: a.note })}</p>}
                {a.kind === 'drawing' && <p>{s('annotations.drawing')}</p>}
                {(a.kind === 'highlight' || a.kind === 'note') && (
                  <TopicEditor
                    topics={a.topics ?? []}
                    all={topicNames}
                    onSave={async (next) => {
                      const saved = (await api<{ topics: string[] }>(`/annotations/${a.id}/topics`, 'PUT', { topics: next })).topics
                      topics.reload()
                      return saved
                    }}
                  />
                )}
                <p className="tools-muted">
                  {[a.chapter, a.locator, sourceName(a.source), new Date(a.createdAt).toLocaleDateString()].filter(Boolean).join(' · ')}{' '}
                  {canOpen(a) && (
                    <button className="tools-link" onClick={() => action.run(() => openMark(a))}>
                      {s('annotations.open')}
                    </button>
                  )}{' '}
                  {a.text && (
                    <ShareHighlight className="tools-link" quote={{ text: a.text, title: a.workTitle ?? a.bookTitle ?? '', author: a.workAuthor ?? a.bookAuthor, workId: a.workId }} />
                  )}{' '}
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
        {selected.length > 0 && (
          <div className="tools-row">
            <span role="status">{s('annotations.selectedCount', { count: selected.length })}</span>
            <button onClick={() => setSelected([])}>{s('annotations.clearSelection')}</button>
          </div>
        )}
        <div className="tools-row">
          <button onClick={() => action.run(() => download(`/annotations/export/json${selectionQuery}`, 'highlights.json'))}>JSON</button>
          <button onClick={() => action.run(() => download(`/annotations/export/markdown${selectionQuery}`, 'highlights.md'))}>{s('annotations.markdown')}</button>
          <button onClick={() => action.run(() => download(`/annotations/export/readwise${selectionQuery}`, 'highlights-readwise.csv'))}>{s('annotations.readwise')}</button>
        </div>
      </Section>
    </RequireSignIn>
  )
}
