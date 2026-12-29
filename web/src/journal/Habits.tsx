import { useEffect, useState } from 'react'
import { own } from '../lib/ownText'
import { api } from '../tools/api'
import { localZone } from './format'
import './own.css'

interface HabitsInfo {
  remindAt: string | null
  remindDays: number[]
  restDays: number[]
  tz: string
}

// Monday to Sunday; 2 January 2000 was a Sunday, day 0.
const DAYS = [1, 2, 3, 4, 5, 6, 0]
const dayName = (d: number) => new Date(Date.UTC(2000, 0, 2 + d)).toLocaleDateString(undefined, { weekday: 'short', timeZone: 'UTC' })

function Days({ label, value, onChange }: { label: string; value: number[]; onChange: (days: number[]) => void }) {
  return (
    <fieldset className="own-days">
      <legend>{label}</legend>
      {DAYS.map((d) => (
        <label key={d}>
          <input type="checkbox" checked={value.includes(d)} onChange={(e) => onChange(e.target.checked ? [...value, d] : value.filter((x) => x !== d))} /> {dayName(d)}
        </label>
      ))}
    </fieldset>
  )
}

/** A reminder to read, and the days that don't break a streak. */
export function Habits({ onChange }: { onChange?: () => void }) {
  const [habits, setHabits] = useState<HabitsInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    api<HabitsInfo>('/journal/habits').then(setHabits, () => undefined)
  }, [])
  if (!habits) return null
  const save = async (change: Partial<HabitsInfo>) => {
    setError(null)
    const before = habits
    setHabits({ ...habits, ...change })
    try {
      setHabits(await api<HabitsInfo>('/journal/habits', 'PUT', { ...change, tz: localZone() }))
      onChange?.()
    } catch (e) {
      setHabits(before)
      setError((e as Error).message)
    }
  }
  return (
    <section aria-labelledby="h-habits" className="own-habits">
      <h2 id="h-habits">{own('habits')}</h2>
      <label>
        <input type="checkbox" checked={!!habits.remindAt} onChange={(e) => void save({ remindAt: e.target.checked ? '20:00' : null })} /> {own('remind')}
      </label>
      {habits.remindAt && (
        <>
          <label>
            {own('remind.at')} <input type="time" required value={habits.remindAt} onChange={(e) => e.target.value && void save({ remindAt: e.target.value })} />
          </label>
          <Days label={own('remind.days')} value={habits.remindDays} onChange={(remindDays) => void save({ remindDays })} />
          <p className="muted small">{own('remind.help')}</p>
        </>
      )}
      <Days label={own('rest')} value={habits.restDays} onChange={(restDays) => void save({ restDays })} />
      <p className="muted small">{own('rest.help')}</p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
