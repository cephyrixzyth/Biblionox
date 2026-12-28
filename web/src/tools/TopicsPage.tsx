import { useState } from 'react'
import { t } from '../i18n'
import { href } from '../router'
import { ShareHighlight } from '../share/ShareHighlight'
import { canOpen, openMark, type Annotation } from './AnnotationsPage'
import { api } from './api'
import { s } from './strings'
import { TopicEditor } from './TopicEditor'
import { Notice, RequireSignIn, useAction, useLoad } from './ui'
import './topics.css'

/** Highlights from every book, gathered by the topics put on them. */
export function TopicsPage() {
  // Empty means every highlight that has a topic.
  const [topic, setTopic] = useState('')
  const [q, setQ] = useState('')
  const topics = useLoad(() => api<{ topics: { name: string; count: number }[] }>('/annotations/topics'))
  const params = new URLSearchParams({ topic, ...(q ? { q } : {}) })
  const marks = useLoad(() => api<{ annotations: Annotation[] }>(`/annotations?${params}`), [topic, q])
  const action = useAction()
  const names = topics.data?.topics.map((x) => x.name) ?? []

  const books = new Map<string, Annotation[]>()
  for (const a of marks.data?.annotations ?? []) {
    const title = a.workTitle ?? a.bookTitle ?? '?'
    books.set(title, [...(books.get(title) ?? []), a])
  }

  return (
    <RequireSignIn>
      <h1>{t('topics.title')}</h1>
      <p>
        <a href={href.page('annotations')}>{s('annotations.title')}</a>
      </p>
      {(topics.error || marks.error) && <p role="alert">{topics.error ?? marks.error}</p>}
      {topics.data && !topics.data.topics.length && <p>{t('topics.empty')}</p>}
      {!!topics.data?.topics.length && (
        <>
          <div className="topic-filter" role="group" aria-label={t('topics.filter')}>
            <button type="button" aria-pressed={!topic} onClick={() => setTopic('')}>
              {t('topics.all')}
            </button>
            {topics.data.topics.map((x) => (
              <button key={x.name} type="button" aria-pressed={topic === x.name} onClick={() => setTopic(x.name)}>
                {x.name} ({x.count})
              </button>
            ))}
          </div>
          <div className="tools-row">
            <label>
              {s('annotations.search')}
              <input type="search" value={q} onChange={(e) => setQ(e.target.value)} />
            </label>
          </div>
          {marks.data && !marks.data.annotations.length && <p>{t('topics.noMatches')}</p>}
        </>
      )}
      <Notice message={action.message} />
      {[...books.entries()].map(([title, items]) => (
        <article key={title} className="tools-book">
          <h3>{items[0].workId && items[0].workTitle ? <a href={href.work(items[0].workId)}>{title}</a> : title}</h3>
          <ul className="tools-list">
            {items.map((a) => (
              <li key={a.id} className="tools-annotation">
                {a.text && <blockquote>{a.text}</blockquote>}
                {a.note && <p>{s('annotations.note', { note: a.note })}</p>}
                <TopicEditor
                  topics={a.topics ?? []}
                  all={names}
                  onSave={async (next) => {
                    const saved = (await api<{ topics: string[] }>(`/annotations/${a.id}/topics`, 'PUT', { topics: next })).topics
                    topics.reload()
                    marks.reload()
                    return saved
                  }}
                />
                <p className="tools-muted">
                  {a.chapter}{' '}
                  {canOpen(a) && (
                    <button className="tools-link" onClick={() => action.run(() => openMark(a))}>
                      {s('annotations.open')}
                    </button>
                  )}{' '}
                  {a.text && <ShareHighlight className="tools-link" quote={{ text: a.text, title: a.workTitle ?? a.bookTitle ?? '', author: a.workAuthor ?? a.bookAuthor, workId: a.workId }} />}
                </p>
              </li>
            ))}
          </ul>
        </article>
      ))}
    </RequireSignIn>
  )
}
