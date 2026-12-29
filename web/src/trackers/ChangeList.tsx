import { api } from '../tools/api'
import { Notice, useAction, useLoad } from '../tools/ui'
import { changeText, type ChangeKey } from '../lib/changeText'

interface Change {
  id: string
  kind: 'edit' | 'match'
  by: string | null
  from: string | null
  at: string
  fields: string[]
}

const KNOWN = ['title', 'subtitle', 'authors', 'narrators', 'description', 'publisher', 'publishedDate', 'language', 'subjects', 'genres', 'series', 'isbn', 'asin', 'ddc', 'lcc', 'issueNumber', 'volume', 'credits', 'ageRating', 'rightToLeft', 'coverUrl', 'chapters']

function fieldNames(fields: string[]) {
  const text = [...new Set(fields.map((f) => changeText((KNOWN.includes(f) ? f : 'other') as ChangeKey)))].join(', ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

const what = (c: Change) => {
  const source = (c.from ?? '').replace(/^builtin\./, '')
  if (c.kind === 'match') return c.by ? changeText('matchBy', { source, name: c.by }) : changeText('matchAlone', { source })
  return c.by ? changeText('editBy', { name: c.by }) : changeText('editAlone')
}

/** What was changed in a book's details, newest first; the newest can be undone, then the one before. */
export function ChangeList({ workId, version, onUndone }: { workId: string; version: number; onUndone: () => void }) {
  const list = useLoad(() => api<{ changes: Change[] }>(`/works/${workId}/metadata/changes`), [workId, version])
  const action = useAction()
  const changes = list.data?.changes ?? []
  if (!changes.length && !action.message) return null
  return (
    <section aria-label={changeText('heading')}>
      <h3>{changeText('heading')}</h3>
      <Notice message={action.message} />
      <ul className="tools-list">
        {changes.map((c, i) => (
          <li key={c.id}>
            <div>
              {what(c)} <span className="muted">{new Date(c.at).toLocaleString()}</span>
              {c.fields.length > 0 && <p className="muted">{fieldNames(c.fields)}</p>}
            </div>
            {i === 0 && (
              <button
                disabled={action.busy}
                onClick={() =>
                  action.run(async () => {
                    await api(`/works/${workId}/metadata/undo`, 'POST', { id: c.id })
                    list.reload()
                    onUndone()
                    return changeText('undone')
                  })
                }
              >
                {changeText('undo')}
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
