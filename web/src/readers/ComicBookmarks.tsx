import type { Annotation } from '@biblionox/api-client'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useApp } from '../context'
import { t } from '../i18n'
import { AnnotationStore } from '../lib/annotations'
import { pageFromLocator } from './PdfReader'

export interface Bookmark extends Annotation {
  /** Counted from 0. */
  page: number
}

/** The bookmarks of one copy of a comic, in page order. Kept with highlights and notes. */
export function useBookmarks(workId: string, holdingId: string) {
  const { client } = useApp()
  const store = useMemo(() => new AnnotationStore(client, workId), [client, workId])
  const [all, setAll] = useState<Annotation[]>([])
  const [error, setError] = useState<string | null>(null)
  const fail = (e: Error) => setError(e.message)

  useEffect(() => {
    let wanted = true
    // Without the list the book still reads.
    store.list().then(
      (list) => wanted && setAll(list),
      () => undefined
    )
    return () => {
      wanted = false
    }
  }, [store])

  const bookmarks = useMemo(
    () =>
      all
        .flatMap((a) => {
          const p = pageFromLocator(a.locator)
          return a.kind === 'bookmark' && p && (!a.holdingId || a.holdingId === holdingId) ? [{ ...a, page: p - 1 }] : []
        })
        .sort((a, b) => a.page - b.page),
    [all, holdingId]
  )

  /** Bookmarks the page, or takes away the bookmarks on the pages shown. */
  const toggle = useCallback(
    (shown: number[]) => {
      setError(null)
      const there = bookmarks.filter((b) => shown.includes(b.page))
      if (there.length) {
        for (const b of there) store.remove(b.id).then(() => setAll((list) => list.filter((a) => a.id !== b.id)), fail)
      } else {
        store.add({ holdingId, kind: 'bookmark', locator: `page:${shown[0] + 1}` }).then((a) => setAll((list) => [...list, a]), fail)
      }
    },
    [bookmarks, store, holdingId]
  )

  const setNote = useCallback(
    (id: string, note: string) => {
      setError(null)
      store.update(id, { note }).then(() => setAll((list) => list.map((a) => (a.id === id ? { ...a, note } : a))), fail)
    },
    [store]
  )

  return { bookmarks, toggle, setNote, error }
}

interface PanelProps {
  bookmarks: Bookmark[]
  shown: number[]
  error: string | null
  onToggle: () => void
  onNote: (id: string, note: string) => void
  onOpen: (page: number) => void
}

export function BookmarkPanel({ bookmarks, shown, error, onToggle, onNote, onOpen }: PanelProps) {
  const here = bookmarks.some((b) => shown.includes(b.page))
  return (
    <aside className="reader-panel comic-marks" aria-label={t('reader.bookmarks')}>
      <h2>{t('reader.bookmarks')}</h2>
      <button onClick={onToggle} aria-pressed={here} aria-keyshortcuts="b">
        {t(here ? 'reader.unbookmark' : 'reader.bookmarkPage')}
      </button>
      {error && <p className="error">{t('error.generic', { message: error })}</p>}
      {!bookmarks.length && <p className="muted">{t('reader.noBookmarks')}</p>}
      <ul>
        {bookmarks.map((b) => (
          <li key={b.id}>
            <button onClick={() => onOpen(b.page)}>{t('reader.pageNumber', { page: String(b.page + 1) })}</button>
            <input
              defaultValue={b.note ?? ''}
              placeholder={t('reader.notePrompt')}
              aria-label={t('reader.noteFor', { page: String(b.page + 1) })}
              maxLength={2000}
              onBlur={(e) => e.target.value !== (b.note ?? '') && onNote(b.id, e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            />
          </li>
        ))}
      </ul>
    </aside>
  )
}
