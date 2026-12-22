import type { AchievementProgress } from '@biblionox/api-client'
import { BookCheck, BookOpenText, Clock, Flame, Headphones, Moon, PenLine, Repeat, Send, Shapes, Star, Sunrise, Target, Timer, Users, type LucideIcon } from 'lucide-react'
import { useApp } from '../context'
import { localZone, shortDate } from '../journal/format'
import { href } from '../router'
import { useLoad } from '../tools/ui'
import { achievementName, s } from './strings'

const ICONS: Record<string, LucideIcon> = {
  books: BookCheck,
  hours: Clock,
  streak: Flame,
  reviews: PenLine,
  ratings: Star,
  audiobooks: Headphones,
  comics: BookOpenText,
  formats: Shapes,
  sitting: Timer,
  night: Moon,
  early: Sunrise,
  goals: Target,
  rereads: Repeat,
  recommendations: Send,
  together: Users
}

function Tile({ a, fresh }: { a: AchievementProgress; fresh: boolean }) {
  const Icon = ICONS[a.metric] ?? Star
  const name = achievementName(a.key, a.target)
  return (
    <li className={a.earnedAt ? 'achievement earned' : 'achievement'}>
      <Icon aria-hidden="true" />
      <div>
        <strong>{name}</strong>
        {fresh && <span className="chip">{s('ach.new')}</span>}
        {a.earnedAt ? (
          <p className="muted">{s('ach.earnedOn', { date: shortDate(a.earnedAt) })}</p>
        ) : (
          <>
            <span className="bar" role="progressbar" aria-valuemin={0} aria-valuemax={a.target} aria-valuenow={a.progress} aria-label={name}>
              <span style={{ width: `${(a.progress / a.target) * 100}%` }} />
            </span>
            <p className="muted">{s('ach.progress', { progress: a.progress, target: a.target })}</p>
          </>
        )}
      </div>
    </li>
  )
}

/** Everything a person has earned from their reading, and how far along the rest is. */
export function AchievementsPage() {
  const { client } = useApp()
  const { data, error } = useLoad(() => client.achievements(localZone()))
  if (error) return <p className="error">{error}</p>
  if (!data) return null

  const earned = data.achievements.filter((a) => a.earnedAt).sort((a, b) => (b.earnedAt ?? '').localeCompare(a.earnedAt ?? ''))
  // Of each ladder (5 books, 10 books, ...) only the next rung shows, so the list stays short.
  const seen = new Set<string>()
  const next = data.achievements.filter((a) => !a.earnedAt && !seen.has(a.metric) && seen.add(a.metric))
  return (
    <div className="social">
      <p className="muted">{s('ach.intro')}</p>
      <p>
        {s('ach.count', { earned: earned.length, total: data.achievements.length })} · <a href={href.page('stats')}>{s('ach.stats')}</a>
      </p>
      {earned.length > 0 && (
        <section aria-label={s('ach.earned')}>
          <h2>{s('ach.earned')}</h2>
          <ul className="achievements">
            {earned.map((a) => (
              <Tile key={a.key} a={a} fresh={data.fresh.includes(a.key)} />
            ))}
          </ul>
        </section>
      )}
      {next.length > 0 && (
        <section aria-label={s('ach.next')}>
          <h2>{s('ach.next')}</h2>
          <ul className="achievements">
            {next.map((a) => (
              <Tile key={a.key} a={a} fresh={false} />
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
