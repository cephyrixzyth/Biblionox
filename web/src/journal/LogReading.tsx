import { useEffect, useState, type FormEvent } from 'react'
import { trk } from '../lib/trackingText'
import { api } from '../tools/api'
import { duration } from './format'
import './tracking.css'

/** A timer kept in this browser, so closing the page doesn't lose it. */
interface Timer {
  startedAt: number
  /** Milliseconds counted before the last pause. */
  kept: number
  /** When it was last started, or null while paused. */
  since: number | null
}
const KEY = 'biblionox.timer.'

function load(workId: string): Timer | null {
  try {
    const t = JSON.parse(localStorage.getItem(KEY + workId) ?? 'null') as Timer | null
    return t && Number.isFinite(t.startedAt) && Number.isFinite(t.kept) ? t : null
  } catch {
    return null
  }
}

const elapsed = (t: Timer, now = Date.now()) => t.kept + (t.since === null ? 0 : Math.max(0, now - t.since))

/** A date and time as the input wants it, in the person's own time. */
const localInput = (at: number) => new Date(at - new Date(at).getTimezoneOffset() * 60_000).toISOString().slice(0, 16)

const blank = { minutes: '', when: '', from: '', to: '' }

/** Reading that no reader here measured: timed, or written down afterwards. */
export function LogReading({ workId, onLogged }: { workId: string; onLogged: () => void }) {
  const [timer, setTimer] = useState(() => load(workId))
  const [draft, setDraft] = useState<typeof blank | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const [, tick] = useState(0)

  const keep = (next: Timer | null) => {
    setTimer(next)
    if (next) localStorage.setItem(KEY + workId, JSON.stringify(next))
    else localStorage.removeItem(KEY + workId)
  }
  const running = timer !== null && timer.since !== null
  useEffect(() => {
    if (!running) return
    const id = setInterval(() => tick((n) => n + 1), 15_000)
    return () => clearInterval(id)
  }, [running])

  function stop() {
    if (!timer) return
    setDraft({ ...blank, minutes: String(Math.max(1, Math.round(elapsed(timer) / 60_000))), when: localInput(timer.startedAt) })
  }

  async function save(e: FormEvent) {
    e.preventDefault()
    if (!draft) return
    setError(null)
    const minutes = Number(draft.minutes)
    const page = (v: string) => (v === '' ? undefined : Number(v))
    const fromPage = page(draft.from)
    const toPage = page(draft.to)
    try {
      await api(`/journal/works/${workId}/sessions`, 'POST', {
        minutes,
        // With no time given it has just ended.
        startedAt: new Date(draft.when ? new Date(draft.when).getTime() : Date.now() - minutes * 60_000).toISOString(),
        ...(fromPage !== undefined && { fromPage }),
        ...(toPage !== undefined && { toPage })
      })
      setDraft(null)
      keep(null)
      setDone(true)
      onLogged()
    } catch (err) {
      setError((err as Error).message)
    }
  }

  const field = (key: 'minutes' | 'from' | 'to', label: string, min: number, max: number, required = false) => (
    <label>
      {label} <input type="number" inputMode="numeric" min={min} max={max} required={required} value={draft![key]} onChange={(e) => setDraft({ ...draft!, [key]: e.target.value })} />
    </label>
  )

  if (draft)
    return (
      <form className="inline-form log-reading" aria-label={trk('log.title')} onSubmit={save}>
        {field('minutes', trk('log.minutes'), 1, 1440, true)}
        <label>
          {trk('log.when')} <input type="datetime-local" value={draft.when} onChange={(e) => setDraft({ ...draft, when: e.target.value })} />
        </label>
        {field('from', trk('log.from'), 0, 100_000)}
        {field('to', trk('log.to'), 0, 100_000)}
        <button type="submit" className="primary">
          {trk('log.save')}
        </button>
        <button type="button" onClick={() => setDraft(null)}>
          {trk('log.cancel')}
        </button>
        {error && (
          <span className="error" role="alert">
            {error}
          </span>
        )}
      </form>
    )
  return (
    <div className="log-reading">
      {timer ? (
        <>
          <span>{trk('log.running', { time: duration(elapsed(timer) / 1000) })}</span>
          <button type="button" onClick={() => keep(running ? { ...timer, kept: elapsed(timer), since: null } : { ...timer, since: Date.now() })}>
            {trk(running ? 'log.pause' : 'log.resume')}
          </button>
          <button type="button" className="primary" onClick={stop}>
            {trk('log.stop')}
          </button>
        </>
      ) : (
        <>
          <button
            type="button"
            onClick={() => {
              setDone(false)
              keep({ startedAt: Date.now(), kept: 0, since: Date.now() })
            }}
          >
            {trk('log.start')}
          </button>
          <button
            type="button"
            onClick={() => {
              setDone(false)
              setDraft(blank)
            }}
          >
            {trk('log.byHand')}
          </button>
        </>
      )}
      <span className="muted" aria-live="polite">
        {done ? trk('log.done') : ''}
      </span>
    </div>
  )
}
