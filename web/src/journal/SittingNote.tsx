import { SITTING_MOODS, type Sitting, type SittingMood } from '@biblionox/api-client'
import { X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useApp } from '../context'
import { duration } from './format'
import { isIncognito } from '../lib/incognito'
import { readerPrefs } from '../lib/prefs'
import { sit, type SittingKey } from '../lib/sittingText'
import type { Route } from '../router'
import './sitting.css'

/** Long enough for the last page's place to reach the server. */
const SETTLE = 1500
/** A shorter look at a book isn't worth summing up. */
const WORTH = 120

export const MOOD_FACES: Record<SittingMood, string> = { delighted: '😍', calm: '😌', amused: '😄', gripped: '😱', moved: '😢', puzzled: '🤔', bored: '😑', sleepy: '😴' }

/** After a book is closed: how long the sitting was and how far it went, and how it felt. */
export function SittingNote({ route }: { route: Route }) {
  const { client } = useApp()
  const [sitting, setSitting] = useState<Sitting | null>(null)
  const [failed, setFailed] = useState(false)
  const open = route.name === 'read' ? route.holdingId : null
  const last = useRef<string | null>(null)
  useEffect(() => {
    const closed = last.current
    last.current = open
    setSitting(null)
    setFailed(false)
    if (open || !closed || !readerPrefs().sittingNote || isIncognito(closed)) return
    let live = true
    const timer = setTimeout(() => void client.lastSitting(closed).then((r) => live && r.sitting && r.sitting.seconds >= WORTH && setSitting(r.sitting), () => undefined), SETTLE)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [open, client])
  if (!sitting) return null
  const { fromFraction: from, toFraction: to, pages } = sitting
  const facts = [pages ? sit('pages', { count: pages }) : null, from !== null && to !== null && to > from ? sit('range', { from: Math.round(from * 100), to: Math.round(to * 100) }) : null].filter(Boolean)
  const feel = (mood: SittingMood | null) => {
    const before = sitting.mood
    setSitting({ ...sitting, mood })
    setFailed(false)
    client.setSittingMood(sitting.id, mood).catch(() => {
      setSitting((s) => s && { ...s, mood: before })
      setFailed(true)
    })
  }
  return (
    <section className="sitting-note" aria-label={sit('title')}>
      <button type="button" className="icon-button" aria-label={sit('close')} onClick={() => setSitting(null)}>
        <X size={18} aria-hidden="true" />
      </button>
      <p role="status">
        <strong>{sit('time', { time: duration(sitting.seconds) })}</strong>
        {facts.length > 0 && <span className="muted"> {facts.join(' · ')}</span>}
      </p>
      <p id="sitting-feel">{sit('feel')}</p>
      <div className="sitting-moods" role="group" aria-labelledby="sitting-feel">
        {SITTING_MOODS.map((m) => (
          <button key={m} type="button" aria-pressed={sitting.mood === m} aria-label={sit(`mood.${m}` as SittingKey)} title={sit(`mood.${m}` as SittingKey)} onClick={() => feel(sitting.mood === m ? null : m)}>
            <span aria-hidden="true">{MOOD_FACES[m]}</span>
          </button>
        ))}
      </div>
      {failed && <p role="alert">{sit('notSaved')}</p>}
    </section>
  )
}
