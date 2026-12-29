import { useState } from 'react'
import { useApp } from '../context'
import { pt } from '../lib/partsText'
import { api } from '../tools/api'
import { Notice, useAction, useLoad } from '../tools/ui'

interface Part {
  id: string
  title: string
  authors: string | null
  readAt: string | null
}

/** One story on each line, with who wrote it after a tab or a slash with spaces around it. */
export const toText = (parts: { title: string; authors: string | null }[]) => parts.map((p) => (p.authors ? `${p.title} / ${p.authors}` : p.title)).join('\n')
export const fromText = (text: string) =>
  text
    .split('\n')
    .map((line) => {
      const cut = Math.max(line.lastIndexOf('\t'), line.lastIndexOf(' / '))
      return cut > 0 ? { title: line.slice(0, cut).trim(), authors: line.slice(cut + 1).replace(/^\s*\/?\s*/, '').trim() || null } : { title: line.trim(), authors: null }
    })
    .filter((p) => p.title)

/** The stories, essays or poems in a book, to tick off one by one. Only admins write the list. */
export function Parts({ workId, admin }: { workId: string; admin: boolean }) {
  const { user } = useApp()
  const { data, reload } = useLoad(() => api<{ parts: Part[] }>(`/works/${workId}/parts`), [workId])
  const [changed, setChanged] = useState<Part[] | null>(null)
  const [text, setText] = useState<string | null>(null)
  const action = useAction()
  const parts = changed ?? data?.parts ?? []
  if (!data || (!parts.length && !admin)) return null
  const send = (path: string, body: object) =>
    action.run(async () => {
      setChanged((await api<{ parts: Part[] }>(path, 'PUT', body)).parts)
      setText(null)
    })
  /** Shown at once, and put back if the server says no. */
  const tick = (part: Part, read: boolean) =>
    action.run(async () => {
      setChanged(parts.map((x) => (x.id === part.id ? { ...x, readAt: read ? new Date().toISOString() : null } : x)))
      try {
        setChanged((await api<{ parts: Part[] }>(`/parts/${part.id}/read`, 'PUT', { read })).parts)
      } catch (err) {
        setChanged(parts)
        throw err
      }
    })
  return (
    <>
      <h2>{pt('title')}</h2>
      {parts.length > 0 && text === null && (
        <>
          <p className="muted" role="status">
            {pt('progress', { done: parts.filter((p) => p.readAt).length, total: parts.length })}
          </p>
          <ol>
            {parts.map((p) => (
              <li key={p.id}>
                <label className="checkbox">
                  <input type="checkbox" checked={!!p.readAt} disabled={action.busy || user.role === 'guest'} onChange={(e) => void tick(p, e.target.checked)} /> {p.title}
                  {p.authors && <span className="muted"> {pt('by', { names: p.authors })}</span>}
                </label>
              </li>
            ))}
          </ol>
        </>
      )}
      {admin && text === null && (
        <button type="button" onClick={() => setText(toText(parts))}>
          {pt(parts.length ? 'change' : 'list')}
        </button>
      )}
      {text !== null && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void send(`/works/${workId}/parts`, { parts: fromText(text) })
          }}
        >
          <label>
            {pt('one')}
            <textarea rows={10} value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          <div className="actions">
            <button type="submit" className="primary" disabled={action.busy}>
              {pt('save')}
            </button>
            {!text.trim() && (
              <button
                type="button"
                disabled={action.busy}
                onClick={() =>
                  void action.run(async () => {
                    const { titles } = await api<{ titles: string[] }>(`/works/${workId}/parts/found`)
                    if (!titles.length) return pt('none')
                    setText(titles.join('\n'))
                  })
                }
              >
                {pt('found')}
              </button>
            )}
            <button type="button" onClick={() => (setText(null), reload())}>
              {pt('cancel')}
            </button>
          </div>
        </form>
      )}
      <Notice message={action.message} />
    </>
  )
}
