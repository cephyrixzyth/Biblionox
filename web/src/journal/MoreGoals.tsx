import type { ReadingGoal } from '@biblionox/api-client'
import { useState, type FormEvent } from 'react'
import { trk } from '../lib/trackingText'
import { api } from '../tools/api'
import './tracking.css'

const METRICS = ['books', 'minutes', 'pages', 'days'] as const
const PERIODS = ['day', 'week', 'month', 'year'] as const

/** The minutes goal that is about today, not one for a week or a year. */
export const dailyMinutes = (goals: ReadingGoal[]) => goals.find((g) => g.metric === 'minutes' && (g.period ?? 'day') === 'day')

/** Yearly books and daily minutes have their own forms. */
const hasOwnForm = (g: { metric: string; period: string }) => (g.metric === 'books' && g.period === 'year') || (g.metric === 'minutes' && g.period === 'day')

/** Goals in pages, days, minutes or books over any span. */
export function MoreGoals({ goals, onChange }: { goals: ReadingGoal[]; onChange: () => void }) {
  const [metric, setMetric] = useState<ReadingGoal['metric']>('pages')
  const [period, setPeriod] = useState<ReadingGoal['period']>('week')
  const [target, setTarget] = useState('')
  const [error, setError] = useState<string | null>(null)
  const periods = PERIODS.filter((p) => !hasOwnForm({ metric, period: p }) && !(metric === 'days' && p === 'day'))
  const chosen = periods.includes(period) ? period : periods[0]

  const run = async (work: Promise<unknown>) => {
    setError(null)
    try {
      await work
      setTarget('')
      onChange()
    } catch (err) {
      setError((err as Error).message)
    }
  }

  return (
    <div className="more-goals">
      <h3>{trk('goals.more')}</h3>
      <ul className="plain">
        {goals
          .filter((g) => !hasOwnForm(g))
          .map((g) => {
            const label = trk(`progress.${g.metric}`, { n: g.progress, target: g.target, when: trk(`now.${g.period}`) })
            return (
              <li key={g.id} className="goal-meter">
                <div className="bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={g.target} aria-valuenow={Math.min(g.progress, g.target)}>
                  <span style={{ width: `${Math.min(100, (g.progress / g.target) * 100)}%` }} />
                </div>
                <span>{label}</span>
                <button type="button" aria-label={trk('goals.remove', { goal: label })} onClick={() => void run(api(`/journal/goals/${g.id}`, 'DELETE'))}>
                  ×
                </button>
              </li>
            )
          })}
      </ul>
      <form
        className="inline-form"
        onSubmit={(e: FormEvent) => {
          e.preventDefault()
          void run(api('/journal/goals', 'PUT', { metric, period: chosen, target: Number(target) }))
        }}
      >
        <label>
          {trk('goals.count')}{' '}
          <select value={metric} onChange={(e) => setMetric(e.target.value as ReadingGoal['metric'])}>
            {METRICS.map((m) => (
              <option key={m} value={m}>
                {trk(`metric.${m}`)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {trk('goals.in')}{' '}
          <select value={chosen} onChange={(e) => setPeriod(e.target.value as ReadingGoal['period'])}>
            {periods.map((p) => (
              <option key={p} value={p}>
                {trk(`period.${p}`)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {trk('goals.target')} <input type="number" min={1} max={100000} inputMode="numeric" required value={target} onChange={(e) => setTarget(e.target.value)} />
        </label>
        <button type="submit">{trk('goals.add')}</button>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
