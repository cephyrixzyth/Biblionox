import { useEffect, useState, type FormEvent } from 'react'
import { useApp } from '../context'
import { Notice, useAction } from '../tools/ui'
import { s } from './strings'

type Mode = 'recommend' | 'together'

/** On a book's page: recommend it to someone on this server, or start reading it together. */
export function BookSocial({ workId }: { workId: string }) {
  const { client, user } = useApp()
  const allowed = ['admin', 'user'].includes(user.role) && !user.kidsMode
  const [enabled, setEnabled] = useState(false)
  const [mode, setMode] = useState<Mode | null>(null)
  const [people, setPeople] = useState<{ id: string; username: string }[] | null>(null)
  const [picked, setPicked] = useState<string[]>([])
  const [text, setText] = useState('')
  const action = useAction()

  useEffect(() => {
    if (!allowed) return
    let live = true
    client.social().then((r) => live && setEnabled(r.enabled), () => undefined)
    return () => {
      live = false
    }
  }, [client, allowed])

  if (!allowed || !enabled) return null

  const open = (m: Mode) => {
    action.setMessage(null)
    setPicked([])
    setText('')
    setMode(mode === m ? null : m)
    if (!people) client.socialPeople().then((r) => setPeople(r.people), (e: Error) => action.setMessage({ text: e.message, error: true }))
  }

  const send = (e: FormEvent) => {
    e.preventDefault()
    if (!picked.length) return action.setMessage({ text: s('people.pick'), error: true })
    void action.run(async () => {
      if (mode === 'recommend') await client.recommend(workId, picked, text.trim() || undefined)
      else await client.startReadingTogether({ workId, userIds: picked, name: text.trim() || undefined })
      const done = mode === 'recommend' ? s('rec.sent.done') : s('together.started')
      setMode(null)
      return done
    })
  }

  return (
    <section className="book-social" aria-label={s('tabs')}>
      <div className="actions">
        <button aria-expanded={mode === 'recommend'} onClick={() => open('recommend')}>
          {s('rec.button')}
        </button>
        <button aria-expanded={mode === 'together'} onClick={() => open('together')}>
          {s('together.button')}
        </button>
      </div>
      {mode && people && (
        <form className="social-form" onSubmit={send} aria-label={mode === 'recommend' ? s('rec.title') : s('together.title')}>
          {people.length === 0 ? (
            <p className="muted">{s('people.none')}</p>
          ) : (
            <>
              <fieldset>
                <legend>{s('people')}</legend>
                {people.map((p) => (
                  <label key={p.id} className="checkbox">
                    <input type="checkbox" checked={picked.includes(p.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, p.id] : picked.filter((id) => id !== p.id))} /> {p.username}
                  </label>
                ))}
              </fieldset>
              <label htmlFor="social-text">{mode === 'recommend' ? s('rec.note') : s('together.name')}</label>
              {mode === 'recommend' ? (
                <textarea id="social-text" rows={2} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} />
              ) : (
                <input id="social-text" maxLength={120} value={text} onChange={(e) => setText(e.target.value)} />
              )}
              <div className="actions">
                <button className="primary" disabled={action.busy}>
                  {mode === 'recommend' ? s('rec.send') : s('together.start')}
                </button>
              </div>
            </>
          )}
        </form>
      )}
      <Notice message={action.message} />
    </section>
  )
}
