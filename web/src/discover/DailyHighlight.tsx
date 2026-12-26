import type { DailyHighlight as Highlight } from '@biblionox/api-client'
import { useCallback, useEffect, useState } from 'react'
import { useApp } from '../context'
import { t } from '../i18n'
import { localZone } from '../journal/format'
import { href } from '../router'
import { ShareHighlight } from '../share/ShareHighlight'
import { canOpen, openMark, type Annotation } from '../tools/AnnotationsPage'
import './dailyHighlight.css'

/** A Home row: one of your own highlights, the same all day. */
export function DailyHighlight({ title }: { title: string }) {
  const { client } = useApp()
  const [highlight, setHighlight] = useState<Highlight | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(
    () =>
      client.dailyHighlight(localZone()).then(
        (r) => setHighlight(r.highlight),
        () => setHighlight(null)
      ),
    [client]
  )
  useEffect(() => {
    void load()
  }, [load])

  if (!highlight?.text) return null
  const book = highlight.workTitle ?? highlight.bookTitle
  const author = highlight.workAuthor ?? highlight.bookAuthor
  const mark = highlight as unknown as Annotation

  const attempt = async (fn: () => Promise<unknown>) => {
    setError(null)
    try {
      await fn()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <section aria-labelledby="h-highlight" className="home-row">
      <h2 id="h-highlight">{title}</h2>
      <figure className="daily-highlight">
        <blockquote>{highlight.text}</blockquote>
        {book && (
          <figcaption>
            {highlight.workId ? <a href={href.work(highlight.workId)}>{book}</a> : book}
            {author && <span className="muted"> · {author}</span>}
          </figcaption>
        )}
        <div className="daily-actions">
          {canOpen(mark) && (
            <button type="button" onClick={() => void attempt(() => openMark(mark))}>
              {t('dailyHighlight.open')}
            </button>
          )}
          <ShareHighlight quote={{ text: highlight.text, title: book ?? '', author, workId: highlight.workId }} />
          <button
            type="button"
            className="link"
            onClick={() =>
              void attempt(async () => {
                await client.skipDailyHighlight(highlight.id)
                await load()
              })
            }
          >
            {t('dailyHighlight.skip')}
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
      </figure>
    </section>
  )
}
