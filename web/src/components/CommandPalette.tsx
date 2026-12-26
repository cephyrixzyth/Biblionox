import type { WorkSummary } from '@biblionox/api-client'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useApp } from '../context'
import { Cover } from './WorkCard'
import { t } from '../i18n'
import { href, navigate } from '../router'

export interface Command {
  id: string
  label: string
  group: 'books' | 'pages' | 'actions' | 'search'
  run: () => void
  /** For a book: shown with its cover. */
  work?: WorkSummary
}

/** Case-insensitive match on every word of the query, in any order. */
export function matches(label: string, query: string): boolean {
  const l = label.toLowerCase()
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => l.includes(w))
}

export function CommandPalette({ commands, open, onClose }: { commands: Command[]; open: boolean; onClose: () => void }) {
  const { client } = useApp()
  const [q, setQ] = useState('')
  const [books, setBooks] = useState<WorkSummary[]>([])
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)

  // Before it is drawn, so nothing typed straight after the shortcut is lost.
  useLayoutEffect(() => {
    if (open) {
      setQ('')
      setActive(0)
      input.current?.focus()
    }
  }, [open])

  useEffect(() => {
    if (!open || q.trim().length < 2) return setBooks([])
    let live = true
    const timer = setTimeout(() => client.works({ q, limit: 8 }).then((r) => live && setBooks(r.works), () => undefined), 150)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [client, q, open])

  const items = useMemo<Command[]>(
    () => [
      ...books.map((b) => ({ id: `book:${b.id}`, label: b.title, group: 'books' as const, run: () => navigate(href.work(b.id)), work: b })),
      ...commands.filter((c) => matches(c.label, q)),
      // Last, so Enter still runs a matching command: searches titles, people, highlights and the words inside books.
      ...(q.trim().length >= 2 ? [{ id: 'search', label: t('palette.searchAll', { q: q.trim() }), group: 'search' as const, run: () => navigate(href.search(q.trim())) }] : [])
    ],
    [books, commands, q]
  )

  if (!open) return null

  function run(c: Command | undefined) {
    if (!c) return
    onClose()
    c.run()
  }

  return (
    <div className="palette-backdrop" onClick={onClose}>
      <div className="palette" role="dialog" aria-modal="true" aria-label={t('palette.title')} onClick={(e) => e.stopPropagation()}>
        <input
          ref={input}
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={items[active] ? `pal-${active}` : undefined}
          placeholder={t('palette.placeholder')}
          aria-label={t('palette.placeholder')}
          value={q}
          onChange={(e) => {
            setQ(e.target.value)
            setActive(0)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose()
            else if (e.key === 'ArrowDown') {
              e.preventDefault()
              setActive((a) => Math.min(items.length - 1, a + 1))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setActive((a) => Math.max(0, a - 1))
            } else if (e.key === 'Enter') run(items[active])
          }}
        />
        <ul id="palette-list" role="listbox">
          {items.length === 0 && <li className="muted">{t('palette.empty')}</li>}
          {items.map((c, i) => (
            <li key={c.id} id={`pal-${i}`} role="option" aria-selected={i === active} onMouseEnter={() => setActive(i)} onClick={() => run(c)}>
              <span className="pal-label">
                {c.work && <Cover work={{ id: c.work.id, title: '', coverUrl: c.work.coverUrl }} size="sm" />}
                <span>{c.label}</span>
              </span>
              <span className="muted">{t(`palette.${c.group}`)}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
