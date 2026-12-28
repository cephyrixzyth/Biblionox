import { useState } from 'react'
import { api } from './api'
import { s } from './strings'
import { Notice, useAction } from './ui'
import './copy-details.css'

export interface CopyFields {
  boughtOn: string | null
  price: number | null
  currency: string | null
  signed: boolean
  firstEdition: boolean
  note: string | null
}

/** What someone records about their own copy: when and for how much it was bought, and so on. */
export function CopyDetails({ id, copy }: { id: string; copy: CopyFields }) {
  const [form, setForm] = useState({
    boughtOn: copy.boughtOn ?? '',
    price: copy.price == null ? '' : String(copy.price),
    currency: copy.currency ?? '',
    signed: !!copy.signed,
    firstEdition: !!copy.firstEdition,
    note: copy.note ?? ''
  })
  const action = useAction()
  const set = (change: Partial<typeof form>) => setForm((f) => ({ ...f, ...change }))
  return (
    <form
      className="copy-details"
      aria-label={s('copyDetails.title')}
      onSubmit={(e) => {
        e.preventDefault()
        void action.run(async () => {
          await api(`/physical/copies/${id}`, 'PATCH', form)
          return s('copyDetails.saved')
        })
      }}
    >
      <h4>{s('copyDetails.title')}</h4>
      <label>
        {s('copyDetails.boughtOn')}
        <input type="date" value={form.boughtOn} onChange={(e) => set({ boughtOn: e.target.value })} />
      </label>
      <label>
        {s('copyDetails.price')}
        <input type="number" min="0" step="any" inputMode="decimal" value={form.price} onChange={(e) => set({ price: e.target.value })} />
      </label>
      <label>
        {s('copyDetails.currency')}
        <input value={form.currency} maxLength={3} pattern="[A-Za-z]{3}" placeholder="USD" onChange={(e) => set({ currency: e.target.value })} />
      </label>
      <label className="copy-details-check">
        <input type="checkbox" checked={form.signed} onChange={(e) => set({ signed: e.target.checked })} />
        {s('copyDetails.signed')}
      </label>
      <label className="copy-details-check">
        <input type="checkbox" checked={form.firstEdition} onChange={(e) => set({ firstEdition: e.target.checked })} />
        {s('copyDetails.firstEdition')}
      </label>
      <label className="copy-details-note">
        {s('copyDetails.note')}
        <textarea value={form.note} maxLength={1000} rows={3} onChange={(e) => set({ note: e.target.value })} />
      </label>
      <button type="submit" disabled={action.busy}>
        {s('copyDetails.save')}
      </button>
      <Notice message={action.message} />
    </form>
  )
}
