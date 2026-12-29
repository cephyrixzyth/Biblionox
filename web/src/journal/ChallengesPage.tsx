import { useState, type FormEvent } from 'react'
import { confirmRemove } from '../components/ask'
import { useApp } from '../context'
import { t } from '../i18n'
import { rt, type ReadingKey } from '../lib/readingText'
import { href } from '../router'
import { api } from '../tools/api'
import { useLoad } from '../tools/ui'
import './challenges.css'

interface BookRef {
  id: string
  title: string
}
interface Prompt {
  id: string
  text: string
  done: boolean
  book: BookRef | null
}
interface Challenge {
  id: string
  name: string
  prompts: Prompt[]
  open?: boolean
  others?: { username: string; done: number; total: number }[]
}
interface Offered {
  id: string
  name: string
  by: string
  prompts: string[]
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')
const IDEAS = Array.from({ length: 24 }, (_, i) => `ch.idea.${i + 1}` as ReadingKey)
const ARTICLE = /^(the|an?|el|la|los|las|una?)\s+/i
const plain = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toUpperCase()

/** For a prompt that is one letter, only the books whose title starts with it. */
function fitting(prompt: string, books: BookRef[]): BookRef[] {
  if (!/^\p{L}$/u.test(prompt)) return books
  return books.filter((b) => [b.title, b.title.replace(ARTICLE, '')].some((title) => plain(title).startsWith(plain(prompt))))
}

function Card({ card, books, onChange, onRemoved }: { card: Challenge; books: BookRef[]; onChange: (c: Challenge) => void; onRemoved: () => void }) {
  const [open, setOpen] = useState<string | null>(null)
  const [book, setBook] = useState('')
  const [error, setError] = useState<string | null>(null)
  const { user } = useApp()
  const done = card.prompts.filter((p) => p.done).length

  const set = async (change: { done: boolean; workId?: string | null }) => {
    setError(null)
    try {
      onChange(await api<Challenge>(`/challenges/${card.id}/prompts/${open}`, 'PUT', change))
      setOpen(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const offer = async (yes: boolean) => {
    setError(null)
    try {
      onChange(await api<Challenge>(`/challenges/${card.id}`, 'PATCH', { open: yes }))
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const remove = async () => {
    if (!(await confirmRemove(rt('ch.removeAsk', { name: card.name }), rt('ch.remove')))) return
    try {
      await api(`/challenges/${card.id}`, 'DELETE')
      onRemoved()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <section className="challenge" aria-label={card.name}>
      <div className="challenge-head">
        <h2>{card.name}</h2>
        <span className="muted" role="status">
          {rt('ch.progress', { done, total: card.prompts.length })}
        </span>
        <button type="button" onClick={() => void remove()}>
          {rt('ch.remove')}
        </button>
      </div>
      <progress value={done} max={card.prompts.length} aria-label={card.name} />
      <ul className="challenge-grid">
        {card.prompts.flatMap((p) => [
          <li key={p.id} className={p.done ? 'done' : undefined}>
            <button type="button" aria-expanded={open === p.id} onClick={() => (setOpen(open === p.id ? null : p.id), setBook(p.book?.id ?? ''))}>
              {p.text}
              {p.done && <span className="challenge-tick"> ✓ <span className="sr">{rt('ch.done')}</span></span>}
            </button>
            {p.book && <a href={href.work(p.book.id)}>{p.book.title}</a>}
          </li>,
          open === p.id && (
            <li key="form" className="challenge-open">
              <form
                className="challenge-form"
                onSubmit={(e) => {
                  e.preventDefault()
                  void set({ done: true, workId: book || null })
                }}
              >
                <strong>{p.text}</strong>
                <label>
                  {rt('ch.book')}{' '}
                  <select value={book} onChange={(e) => setBook(e.target.value)}>
                    <option value="">{rt('ch.noBook')}</option>
                    {fitting(p.text, books).map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.title}
                      </option>
                    ))}
                  </select>
                </label>
                <button type="submit" className="primary">
                  {rt('ch.mark')}
                </button>
                {p.done && (
                  <button type="button" onClick={() => void set({ done: false })}>
                    {rt('ch.unmark')}
                  </button>
                )}
                <button type="button" onClick={() => setOpen(null)}>
                  {t('common.cancel')}
                </button>
              </form>
            </li>
          )
        ])}
      </ul>
      {!!card.others?.length && (
        <div>
          <h3>{rt('ch.others')}</h3>
          <ul className="challenge-others" aria-label={rt('ch.others')}>
            {card.others.map((o) => (
              <li key={o.username}>
                <strong>{o.username}</strong> <progress value={o.done} max={o.total} aria-label={o.username} /> {rt('ch.progress', { done: o.done, total: o.total })}
              </li>
            ))}
          </ul>
        </div>
      )}
      {!user.kidsMode && (
        <div>
          <label className="checkbox">
            <input type="checkbox" checked={!!card.open} onChange={(e) => void offer(e.target.checked)} /> {rt('ch.open')}
          </label>
          <p className="muted small">{rt('ch.open.help')}</p>
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}

/** Reading challenges: cards of prompts, ticked off with finished books. */
export function ChallengesPage() {
  const { data, error, reload } = useLoad(() => api<{ challenges: Challenge[] }>('/challenges'))
  const finished = useLoad(() => api<{ books: BookRef[] }>('/challenges/books'))
  const offered = useLoad(() => api<{ challenges: Offered[] }>('/challenges/open'))
  const [changed, setChanged] = useState<Record<string, Challenge>>({})
  const [form, setForm] = useState({ name: '', from: 'ideas' as 'ideas' | 'letters' | 'own', own: '' })
  const [problem, setProblem] = useState<string | null>(null)

  const start = async (e: FormEvent) => {
    e.preventDefault()
    setProblem(null)
    const prompts = form.from === 'letters' ? LETTERS : form.from === 'ideas' ? IDEAS.map((k) => rt(k)) : form.own.split('\n')
    const name = form.name.trim() || (form.from === 'letters' ? rt('ch.lettersName') : form.from === 'ideas' ? rt('ch.ideasName') : rt('ch.from.own'))
    try {
      await api('/challenges', 'POST', { name, prompts })
      setForm({ ...form, name: '', own: '' })
      reload()
    } catch (err) {
      setProblem((err as Error).message)
    }
  }

  const join = async (id: string) => {
    setProblem(null)
    try {
      await api(`/challenges/open/${id}`, 'POST')
      offered.reload()
      reload()
    } catch (err) {
      setProblem((err as Error).message)
    }
  }

  return (
    <div className="challenges">
      <p className="muted">{rt('ch.intro')}</p>
      {error && <p className="error">{error}</p>}
      {data?.challenges.length === 0 && <p>{rt('ch.none')}</p>}
      {data?.challenges.map((c) => (
        <Card key={c.id} card={changed[c.id] ?? c} books={finished.data?.books ?? []} onChange={(next) => setChanged((all) => ({ ...all, [next.id]: next }))} onRemoved={reload} />
      ))}
      {!!offered.data?.challenges.length && (
        <section aria-labelledby="h-open-challenges">
          <h2 id="h-open-challenges">{rt('ch.open.title')}</h2>
          <ul className="plain">
            {offered.data.challenges.map((c) => (
              <li key={c.id}>
                <details>
                  <summary>
                    {c.name} <span className="muted">{rt('ch.open.by', { name: c.by, total: c.prompts.length })}</span>
                  </summary>
                  <ul>
                    {c.prompts.map((p, i) => (
                      <li key={i}>{p}</li>
                    ))}
                  </ul>
                </details>
                <button type="button" onClick={() => void join(c.id)}>
                  {rt('ch.join', { name: c.name })}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <form className="challenge-new" onSubmit={start} aria-labelledby="h-new-challenge">
        <h2 id="h-new-challenge">{rt('ch.new')}</h2>
        <label>
          {rt('ch.from')}
          <select value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value as typeof form.from })}>
            {(['ideas', 'letters', 'own'] as const).map((k) => (
              <option key={k} value={k}>
                {rt(`ch.from.${k}`)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {rt('ch.name')}
          <input maxLength={120} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </label>
        {form.from === 'own' && (
          <label>
            {rt('ch.own')}
            <textarea rows={6} required value={form.own} onChange={(e) => setForm({ ...form, own: e.target.value })} />
          </label>
        )}
        <button type="submit" className="primary">
          {rt('ch.start')}
        </button>
        {problem && (
          <p className="error" role="alert">
            {problem}
          </p>
        )}
      </form>
    </div>
  )
}
