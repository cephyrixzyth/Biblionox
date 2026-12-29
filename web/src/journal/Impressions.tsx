import { useEffect, useState, type FormEvent } from 'react'
import { rt, type ReadingKey } from '../lib/readingText'
import { api } from '../tools/api'
import { Stars } from './Stars'
import './impressions.css'

const PARTS = ['plot', 'characters', 'writing', 'setting', 'ending', 'narration'] as const
const MOODS = ['adventurous', 'challenging', 'cosy', 'dark', 'emotional', 'funny', 'hopeful', 'informative', 'inspiring', 'lighthearted', 'mysterious', 'reflective', 'relaxing', 'romantic', 'sad', 'scary', 'tense'] as const
const PACES = ['slow', 'medium', 'fast'] as const

type Aspects = Partial<Record<(typeof PARTS)[number], number>>
interface Mine {
  aspects: Aspects
  moods: string[]
  pace: string | null
  contentNotes: string[]
}
interface Others {
  people: number
  aspects: Aspects
  moods: { id: string; count: number }[]
  pace: { id: string; count: number }[]
  contentNotes: { text: string; count: number }[]
}

const word = (kind: 'mood' | 'pace' | 'like', id: string) => rt(`${kind}.${id}` as ReadingKey)

/** Stars for the parts of a book, its moods and pace, and content notes; with what others here said. */
export function Impressions({ workId, audio }: { workId: string; /** There is an audiobook, whose narration can have stars. */ audio: boolean }) {
  const url = `/journal/works/${workId}/impressions`
  const [mine, setMine] = useState<Mine | null>(null)
  const [others, setOthers] = useState<Others | null>(null)
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    setMine(null)
    api<{ mine: Mine; others: Others }>(url).then(
      (r) => live && (setMine(r.mine), setOthers(r.others)),
      () => undefined
    )
    return () => {
      live = false
    }
  }, [url])

  if (!mine) return null

  const save = async (change: Omit<Partial<Mine>, 'aspects'> & { aspects?: Record<string, number | null> }) => {
    setError(null)
    try {
      setMine(await api<Mine>(url, 'PUT', change))
      return true
    } catch (e) {
      setError((e as Error).message)
      return false
    }
  }
  const addNote = async (e: FormEvent) => {
    e.preventDefault()
    if (note.trim() && (await save({ contentNotes: [...mine.contentNotes, note.trim()] }))) setNote('')
  }
  const parts = PARTS.filter((p) => p !== 'narration' || audio)
  const said = mine.moods.length + mine.contentNotes.length + Object.keys(mine.aspects).length > 0 || !!mine.pace || !!others?.people

  return (
    <details className="impressions" open={said}>
      <summary>{rt('like.title')}</summary>
      <div className="impressions-body">
      <div className="impression-parts">
        {parts.map((part) => (
          <div key={part}>
            <span>{word('like', part)}</span>
            <Stars value={mine.aspects[part] ?? null} label={rt('like.starsFor', { part: word('like', part) })} onChange={(stars) => void save({ aspects: { [part]: stars } })} />
          </div>
        ))}
      </div>
      <div role="group" aria-label={rt('like.moods')} className="impression-moods">
        {MOODS.map((m) => {
          const on = mine.moods.includes(m)
          return (
            <button key={m} type="button" aria-pressed={on} onClick={() => void save({ moods: on ? mine.moods.filter((x) => x !== m) : [...mine.moods, m] })}>
              {word('mood', m)}
            </button>
          )
        })}
      </div>
      <label>
        {rt('like.pace')}{' '}
        <select value={mine.pace ?? ''} onChange={(e) => void save({ pace: e.target.value || null })}>
          <option value="">{rt('pace.none')}</option>
          {PACES.map((p) => (
            <option key={p} value={p}>
              {word('pace', p)}
            </option>
          ))}
        </select>
      </label>
      <form className="impression-notes" onSubmit={addNote}>
        <strong>{rt('like.notes')}</strong>
        <span className="muted small">{rt('like.notesHelp')}</span>
        {mine.contentNotes.length > 0 && (
          <ul className="chips">
            {mine.contentNotes.map((n) => (
              <li key={n}>
                <button type="button" aria-label={rt('like.removeNote', { note: n })} onClick={() => void save({ contentNotes: mine.contentNotes.filter((x) => x !== n) })}>
                  {n} <span aria-hidden="true">×</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <span className="row">
          <input aria-label={rt('like.addNote')} placeholder={rt('like.addNote')} maxLength={60} value={note} onChange={(e) => setNote(e.target.value)} />
          <button type="submit">{rt('like.add')}</button>
        </span>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {others && others.people > 0 && (
        <section className="impression-others">
          <h3>{rt('like.others', { count: others.people })}</h3>
          <div className="impression-parts">
            {parts.filter((p) => others.aspects[p] !== undefined).map((p) => (
              <div key={p}>
                <span>{word('like', p)}</span>
                <Stars value={others.aspects[p]!} />
              </div>
            ))}
          </div>
          <ul className="chips">
            {others.moods.map((m) => (
              <li key={m.id} className="chip">
                {word('mood', m.id)} {m.count}
              </li>
            ))}
            {others.pace.map((p) => (
              <li key={p.id} className="chip">
                {rt('like.pace')}: {word('pace', p.id)} {p.count}
              </li>
            ))}
          </ul>
          {others.contentNotes.length > 0 && (
            <details>
              <summary>{rt('like.showNotes')}</summary>
              <p>{others.contentNotes.map((n) => (n.count > 1 ? `${n.text} (${n.count})` : n.text)).join(', ')}</p>
            </details>
          )}
        </section>
      )}
      </div>
    </details>
  )
}
