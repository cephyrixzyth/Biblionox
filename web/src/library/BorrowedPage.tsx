import { useState, type FormEvent } from 'react'
import { currentLocale } from '../i18n'
import { bt } from '../lib/borrowedText'
import { api } from '../tools/api'
import { Notice, useAction, useLoad } from '../tools/ui'
import { dayFromNow, daysUntil } from './borrowedDays'
import './borrowed.css'

interface BorrowedBook {
  id: string
  title: string
  author: string | null
  place: string | null
  note: string | null
  dueOn: string | null
  renewals: number
  returnedAt: string | null
}

/** How long most libraries lend a book for. */
const USUAL_DAYS = 21
const EMPTY = () => ({ title: '', author: '', place: '', note: '', dueOn: dayFromNow(USUAL_DAYS) })

const shown = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString(currentLocale(), { timeZone: 'UTC', dateStyle: 'medium' })

function Due({ book }: { book: BorrowedBook }) {
  if (!book.dueOn) return <>{bt('noDate')}</>
  const left = daysUntil(book.dueOn)
  return (
    <>
      {bt('dueOn', { date: shown(book.dueOn) })} ·{' '}
      <span className={left < 0 ? 'borrowed-late' : undefined}>{left < 0 ? bt('late', { count: -left }) : left === 0 ? bt('today') : bt('in', { count: left })}</span>
      {book.renewals > 0 && <> · {bt('renewed', { count: book.renewals })}</>}
    </>
  )
}

/** Books someone has out from a library or a friend, and when each is due back. */
export function BorrowedPage() {
  const { data, error, reload } = useLoad(() => api<{ out: BorrowedBook[]; returned: BorrowedBook[] }>('/borrowed'))
  const action = useAction()
  const [form, setForm] = useState(EMPTY)
  const [renewing, setRenewing] = useState<{ id: string; dueOn: string } | null>(null)
  const places = [...new Set([...(data?.out ?? []), ...(data?.returned ?? [])].map((b) => b.place).filter((p): p is string => !!p))]

  const change = (id: string, body: object) =>
    action.run(async () => {
      await api(`/borrowed/${id}`, 'PATCH', body)
      setRenewing(null)
      reload()
    })
  const remove = (id: string) => action.run(async () => (await api(`/borrowed/${id}`, 'DELETE'), reload()))
  const add = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      await api('/borrowed', 'POST', form)
      // The next one is most likely from the same place, due the same day.
      setForm((f) => ({ ...EMPTY(), place: f.place, dueOn: f.dueOn }))
      reload()
    })
  }
  const what = (b: BorrowedBook) => (
    <>
      <strong>{b.title}</strong>
      {b.author && <> · {b.author}</>}
    </>
  )

  return (
    <div className="prefs">
      <p className="muted">{bt('help')}</p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <Notice message={action.message} />
      <section aria-labelledby="borrowed-out">
        <h2 id="borrowed-out">{bt('out')}</h2>
        {data && !data.out.length && <p className="muted">{bt('none')}</p>}
        <ul className="borrowed-list">
          {data?.out.map((b) => (
            <li key={b.id}>
              <div className="borrowed-what">
                {what(b)}
                <p className="muted">
                  {b.place && <>{b.place} · </>}
                  <Due book={b} />
                </p>
                {b.note && <p>{b.note}</p>}
              </div>
              {renewing?.id === b.id ? (
                <form
                  className="actions"
                  onSubmit={(e) => {
                    e.preventDefault()
                    void change(b.id, { dueOn: renewing.dueOn, renewed: true })
                  }}
                >
                  <input type="date" required autoFocus aria-label={bt('renew.until', { title: b.title })} value={renewing.dueOn} onChange={(e) => setRenewing({ id: b.id, dueOn: e.target.value })} />
                  <button type="submit" className="primary" disabled={action.busy}>
                    {bt('renew.save')}
                  </button>
                  <button type="button" onClick={() => setRenewing(null)}>
                    {bt('cancel')}
                  </button>
                </form>
              ) : (
                <div className="actions">
                  <button type="button" aria-label={bt('renew.of', { title: b.title })} onClick={() => setRenewing({ id: b.id, dueOn: dayFromNow(Math.max(USUAL_DAYS, b.dueOn ? daysUntil(b.dueOn) + USUAL_DAYS : 0)) })}>
                    {bt('renew')}
                  </button>
                  <button type="button" aria-label={bt('return.of', { title: b.title })} disabled={action.busy} onClick={() => void change(b.id, { returned: true })}>
                    {bt('return')}
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>
      <section aria-labelledby="borrowed-add">
        <h2 id="borrowed-add">{bt('add')}</h2>
        <form className="borrowed-add" onSubmit={add}>
          {(['title', 'author', 'place', 'note'] as const).map((k) => (
            <label key={k}>
              {bt(k)}
              <input required={k === 'title'} maxLength={k === 'note' ? 500 : k === 'place' ? 200 : 300} list={k === 'place' ? 'borrowed-places' : undefined} value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
            </label>
          ))}
          <label>
            {bt('due')}
            <input type="date" value={form.dueOn} onChange={(e) => setForm({ ...form, dueOn: e.target.value })} />
          </label>
          <datalist id="borrowed-places">
            {places.map((p) => (
              <option key={p} value={p} />
            ))}
          </datalist>
          <button type="submit" className="primary" disabled={action.busy}>
            {bt('save')}
          </button>
        </form>
      </section>
      {!!data?.returned.length && (
        <section aria-labelledby="borrowed-returned">
          <h2 id="borrowed-returned">{bt('returned')}</h2>
          <ul className="borrowed-list">
            {data.returned.map((b) => (
              <li key={b.id}>
                <div className="borrowed-what">
                  {what(b)}
                  <p className="muted">
                    {b.place && <>{b.place} · </>}
                    {new Date(b.returnedAt!).toLocaleDateString(currentLocale(), { dateStyle: 'medium' })}
                  </p>
                </div>
                <div className="actions">
                  <button type="button" aria-label={bt('undo.of', { title: b.title })} disabled={action.busy} onClick={() => void change(b.id, { returned: false })}>
                    {bt('undo')}
                  </button>
                  <button type="button" aria-label={bt('remove.of', { title: b.title })} disabled={action.busy} onClick={() => void remove(b.id)}>
                    {bt('remove')}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
