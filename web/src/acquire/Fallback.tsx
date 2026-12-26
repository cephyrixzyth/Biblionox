import { useState } from 'react'
import { api } from '../tools/api'
import { Notice, useAction } from '../tools/ui'
import { a, type AcquireKey, type Format } from './strings'
import './fallback.css'

export interface Order {
  format: Format
  hours: number
}

/** "The audiobook first, the ebook if there is none after so many hours", or the reverse. */
export function Fallback({ item, onChange }: { item: { id: string; title: string; format: Format; fallback?: Order | null; after?: Order | null }; onChange: () => void }) {
  const [open, setOpen] = useState(false)
  const [hours, setHours] = useState(24)
  const action = useAction()
  if (item.format === 'comic') return null
  const other: Format = item.format === 'audiobook' ? 'ebook' : 'audiobook'
  const save = (fallback: Order | null) =>
    action.run(async () => {
      await api(`/acquisition/wanted/${item.id}`, 'PATCH', { fallback })
      setOpen(false)
      onChange()
    })
  if (item.after) return <div className="fallback tools-muted">{a(`wanted.after.${item.after.format}` as AcquireKey, { hours: item.after.hours })}</div>
  return (
    <div className="fallback">
      {item.fallback ? (
        <>
          <span className="tools-muted">{a(`wanted.fallback.${item.fallback.format}` as AcquireKey, { hours: item.fallback.hours })}</span>
          <button className="tools-link" disabled={action.busy} aria-label={a('wanted.fallbackRemoveFor', { title: item.title })} onClick={() => void save(null)}>
            {a('wanted.fallbackRemove')}
          </button>
        </>
      ) : !open ? (
        <button className="tools-link" aria-label={a(`wanted.fallbackAddFor.${other}` as AcquireKey, { title: item.title })} onClick={() => setOpen(true)}>
          {a(`wanted.fallbackAdd.${other}` as AcquireKey)}
        </button>
      ) : (
        <form
          className="tools-row"
          onSubmit={(e) => {
            e.preventDefault()
            void save({ format: other, hours })
          }}
        >
          <label>
            {a(`wanted.fallbackHours.${item.format}` as AcquireKey)}
            <input type="number" min={0} max={720} value={hours} onChange={(e) => setHours(Number(e.target.value))} />
          </label>
          <button disabled={action.busy}>{a('common.save')}</button>
          <button type="button" onClick={() => setOpen(false)}>
            {a('common.cancel')}
          </button>
        </form>
      )}
      <Notice message={action.message} />
    </div>
  )
}
