import type { ReadingGoal, ReadingInsights, ReadingStats, YearInReview } from '@biblionox/api-client'
import { useEffect, useState, type FormEvent } from 'react'
import { useApp } from '../context'
import { t } from '../i18n'
import { href } from '../router'
import { Breakdown, Records } from './Breakdown'
import { duration, localZone, monthName, shortDate, starsText } from './format'
import { Habits } from './Habits'
import { dailyMinutes, MoreGoals } from './MoreGoals'
import { monthOf, monthTitle } from './months'
import { ShareLinks } from '../share/ShareLinks'
import { ReadingSpeed } from './ReadingSpeed'
import { Stars } from './Stars'

const RANGES = [7, 30, 90, 365]

/** Minutes per day as bars, reading and listening stacked, with the date on hover and for screen readers. */
function DayBars({ days }: { days: ReadingStats['days'] }) {
  const max = Math.max(60, ...days.map((d) => d.readSeconds + d.listenSeconds))
  return (
    <div className="daybars" role="list" aria-label={t('stats.perDay')}>
      {days.map((d) => {
        const total = d.readSeconds + d.listenSeconds
        const label = `${shortDate(`${d.date}T12:00:00Z`)}: ${total ? duration(total) : t('stats.none')}`
        return (
          <div key={d.date} className="daybar" role="listitem" title={label} aria-label={label}>
            <span className="daybar-listen" style={{ height: `${(d.listenSeconds / max) * 100}%` }} />
            <span className="daybar-read" style={{ height: `${(d.readSeconds / max) * 100}%` }} />
          </div>
        )
      })}
    </div>
  )
}

/** The last year as a grid of days, darker for more time. */
function Calendar({ days }: { days: ReadingStats['days'] }) {
  const level = (s: number) => (s <= 0 ? 0 : s < 15 * 60 ? 1 : s < 30 * 60 ? 2 : s < 60 * 60 ? 3 : 4)
  // Pad the start so each column is one week, Monday first.
  const first = new Date(`${days[0]?.date ?? '2000-01-03'}T12:00:00Z`).getUTCDay()
  const pad = (first + 6) % 7
  return (
    <div className="calendar" aria-hidden="true">
      {Array.from({ length: pad }, (_, i) => (
        <span key={`p${i}`} className="cal-day cal-pad" />
      ))}
      {days.map((d) => (
        <span key={d.date} className={`cal-day cal-${level(d.readSeconds + d.listenSeconds)}`} title={`${shortDate(`${d.date}T12:00:00Z`)}: ${duration(d.readSeconds + d.listenSeconds)}`} />
      ))}
    </div>
  )
}

function Goals({ goals, onChange }: { goals: ReadingGoal[]; onChange: () => void }) {
  const { client } = useApp()
  const year = new Date().getFullYear()
  const books = goals.find((g) => g.metric === 'books' && g.year === year)
  const minutes = dailyMinutes(goals)
  const [bookTarget, setBookTarget] = useState(String(books?.target ?? ''))
  const [minuteTarget, setMinuteTarget] = useState(String(minutes?.target ?? ''))
  const [error, setError] = useState<string | null>(null)

  async function save(e: FormEvent, metric: 'books' | 'minutes', value: string, existing?: ReadingGoal) {
    e.preventDefault()
    setError(null)
    try {
      if (!value && existing) await client.deleteGoal(existing.id)
      else if (value) await client.setGoal(metric === 'books' ? { metric, year, target: Number(value) } : { metric, target: Number(value) })
      onChange()
    } catch (err) {
      setError((err as Error).message)
    }
  }

  const meter = (g: ReadingGoal | undefined, label: string) =>
    g && (
      <div className="goal-meter">
        <div className="bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={g.target} aria-valuenow={Math.min(g.progress, g.target)}>
          <span style={{ width: `${Math.min(100, (g.progress / g.target) * 100)}%` }} />
        </div>
        <span>{label}</span>
      </div>
    )

  return (
    <section aria-labelledby="h-goals">
      <h2 id="h-goals">{t('stats.goals')}</h2>
      {meter(books, t('stats.booksGoalProgress', { n: String(books?.progress ?? 0), target: String(books?.target ?? 0), year: String(year) }))}
      {meter(minutes, t('stats.minutesGoalProgress', { n: String(minutes?.progress ?? 0), target: String(minutes?.target ?? 0) }))}
      <div className="actions">
        <form className="inline-form" onSubmit={(e) => save(e, 'books', bookTarget, books)}>
          <label>
            {t('stats.booksGoal', { year: String(year) })} <input type="number" min={1} max={100000} inputMode="numeric" value={bookTarget} onChange={(e) => setBookTarget(e.target.value)} />
          </label>
          <button type="submit">{t('journal.save')}</button>
        </form>
        <form className="inline-form" onSubmit={(e) => save(e, 'minutes', minuteTarget, minutes)}>
          <label>
            {t('stats.minutesGoal')} <input type="number" min={1} max={1440} inputMode="numeric" value={minuteTarget} onChange={(e) => setMinuteTarget(e.target.value)} />
          </label>
          <button type="submit">{t('journal.save')}</button>
        </form>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <MoreGoals goals={goals} onChange={onChange} />
    </section>
  )
}

/** Reading and listening time, streaks, goals and the books you spent longest with. */
export function StatsPage() {
  const { client } = useApp()
  const [days, setDays] = useState(30)
  const [stats, setStats] = useState<ReadingStats | null>(null)
  const [year, setYear] = useState<ReadingStats | null>(null)
  const [goals, setGoals] = useState<ReadingGoal[] | null>(null)
  const [insights, setInsights] = useState<ReadingInsights | null>(null)
  const [error, setError] = useState<string | null>(null)
  const tz = localZone()

  useEffect(() => {
    // An answer for a range that has since been changed is dropped.
    let live = true
    setError(null)
    client.readingStats({ days, tz }).then(
      (s) => live && setStats(s),
      (e: Error) => live && setError(e.message)
    )
    return () => {
      live = false
    }
  }, [client, days, tz])
  useEffect(() => {
    client.readingStats({ days: 365, tz }).then(setYear, () => setYear(null))
  }, [client, tz])
  // The same days as the rest of the page.
  const [from, to] = [stats?.from, stats?.to]
  useEffect(() => {
    if (!from || !to) return
    let live = true
    client.readingInsights({ from, to, tz }).then(
      (i) => live && setInsights(i),
      () => live && setInsights(null)
    )
    return () => {
      live = false
    }
  }, [client, from, to, tz])
  const loadGoals = () => client.goals(tz).then((r) => setGoals(r.goals), () => setGoals([]))
  useEffect(() => {
    loadGoals()
  }, [client, tz])

  if (!stats) return error ? <p className="error">{t('error.generic', { message: error })}</p> : <p aria-busy="true">{t('reader.loading')}</p>
  const total = stats.totals.readSeconds + stats.totals.listenSeconds

  return (
    <>
      <h1>{t('nav.stats')}</h1>
      <div className="toolbar">
        <label>
          {t('stats.range')}{' '}
          <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {RANGES.map((d) => (
              <option key={d} value={d}>
                {t('stats.lastDays', { days: String(d) })}
              </option>
            ))}
          </select>
        </label>
      </div>
      <dl className="stat-tiles">
        <div>
          <dt>{t('stats.total')}</dt>
          <dd>{duration(total)}</dd>
        </div>
        <div>
          <dt>{t('stats.reading')}</dt>
          <dd>{duration(stats.totals.readSeconds)}</dd>
        </div>
        <div>
          <dt>{t('stats.listening')}</dt>
          <dd>{duration(stats.totals.listenSeconds)}</dd>
        </div>
        <div>
          <dt>{t('stats.activeDays')}</dt>
          <dd>{stats.totals.activeDays}</dd>
        </div>
        <div>
          <dt>{t('stats.streak')}</dt>
          <dd>{t('stats.days', { n: String(stats.streak.current) })}</dd>
        </div>
        <div>
          <dt>{t('stats.longestStreak')}</dt>
          <dd>{t('stats.days', { n: String(stats.streak.longest) })}</dd>
        </div>
        <div>
          <dt>{t('stats.finishedAll')}</dt>
          <dd>{stats.totals.finishedAllTime}</dd>
        </div>
      </dl>

      <section aria-labelledby="h-perday">
        <h2 id="h-perday">{t('stats.perDay')}</h2>
        <p className="legend muted">
          <span className="swatch swatch-read" /> {t('stats.reading')} <span className="swatch swatch-listen" /> {t('stats.listening')}
        </p>
        <DayBars days={stats.days} />
      </section>

      {insights && insights.totals.seconds > 0 && <Breakdown data={insights} />}

      {goals && <Goals key={goals.map((g) => `${g.id}:${g.target}`).join()} goals={goals} onChange={loadGoals} />}
      <Habits onChange={() => void client.readingStats({ days, tz }).then(setStats, () => undefined)} />

      {year && (
        <section aria-labelledby="h-calendar">
          <h2 id="h-calendar">{t('stats.calendar')}</h2>
          <Calendar days={year.days} />
        </section>
      )}

      {stats.topBooks.length > 0 && (
        <section aria-labelledby="h-top">
          <h2 id="h-top">{t('stats.topBooks')}</h2>
          <ol className="top-books">
            {stats.topBooks.map((b) => (
              <li key={b.workId}>
                <a href={href.work(b.workId)}>{b.title}</a>
                {b.authors.length > 0 && <span className="muted"> · {b.authors.join(', ')}</span>} · {duration(b.seconds)}
              </li>
            ))}
          </ol>
        </section>
      )}

      {insights && <Records records={insights.records} />}
      <ReadingSpeed />
      <ShareLinks />

      <section aria-labelledby="h-years">
        <h2 id="h-years">{t('stats.yearInReview')}</h2>
        <p>
          <a className="button" href={href.page(`month/${monthOf(new Date())}`)}>
            {monthTitle(monthOf(new Date()))}
          </a>
        </p>
        <ul className="chips">
          {[...new Set([new Date().getFullYear(), ...stats.finishedByYear.map((y) => y.year)])]
            .sort((a, b) => b - a)
            .map((y) => {
              const n = stats.finishedByYear.find((f) => f.year === y)?.count ?? 0
              return (
                <li key={y}>
                  <a className="button" href={href.page(`year/${y}`)}>
                    {t('stats.yearLink', { year: String(y), n: String(n) })}
                  </a>
                </li>
              )
            })}
        </ul>
      </section>
    </>
  )
}

/** One year: books finished, time spent, the busiest month and favourite authors. */
export function YearPage({ year }: { year: number }) {
  const { client } = useApp()
  const [review, setReview] = useState<YearInReview | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    setReview(null)
    setError(null)
    client.yearInReview(year, localZone()).then(
      (r) => live && setReview(r),
      (e: Error) => live && setError(e.message)
    )
    return () => {
      live = false
    }
  }, [client, year])

  if (error) return <p className="error">{t('error.generic', { message: error })}</p>
  if (!review) return <p aria-busy="true">{t('reader.loading')}</p>
  const maxMonth = Math.max(1, ...review.months.map((m) => m.seconds))

  return (
    <article className="year">
      <p>
        <a href={href.page('stats')}>{t('stats.back')}</a>
      </p>
      <h1>{t('year.title', { year: String(year) })}</h1>
      {review.totals.books === 0 && review.totals.readSeconds + review.totals.listenSeconds === 0 ? (
        <p>{t('year.empty')}</p>
      ) : (
        <>
          <p className="year-lead">
            {t('year.lead', {
              books: String(review.totals.books),
              time: duration(review.totals.readSeconds + review.totals.listenSeconds),
              days: String(review.totals.activeDays)
            })}
          </p>
          <dl className="stat-tiles">
            <div>
              <dt>{t('stats.reading')}</dt>
              <dd>{duration(review.totals.readSeconds)}</dd>
            </div>
            <div>
              <dt>{t('stats.listening')}</dt>
              <dd>{duration(review.totals.listenSeconds)}</dd>
            </div>
            <div>
              <dt>{t('stats.longestStreak')}</dt>
              <dd>{t('stats.days', { n: String(review.longestStreak) })}</dd>
            </div>
            {review.busiestMonth && (
              <div>
                <dt>{t('year.busiestMonth')}</dt>
                <dd>{monthName(review.busiestMonth)}</dd>
              </div>
            )}
            {review.averageRating != null && (
              <div>
                <dt>{t('year.averageRating')}</dt>
                <dd>{t('journal.ratingOf', { stars: starsText(review.averageRating) })}</dd>
              </div>
            )}
          </dl>
          <section aria-labelledby="h-months">
            <h2 id="h-months">{t('year.months')}</h2>
            <ul className="months">
              {review.months.map((m) => (
                <li key={m.month}>
                  <span className="month-name">{monthName(m.month)}</span>
                  <span className="month-bar">
                    <span style={{ width: `${(m.seconds / maxMonth) * 100}%` }} />
                  </span>
                  <span className="muted">
                    {duration(m.seconds)}
                    {m.finished > 0 && ` · ${t('year.finishedN', { n: String(m.finished) })}`}
                  </span>
                </li>
              ))}
            </ul>
          </section>
          {review.topAuthors.length > 0 && (
            <section aria-labelledby="h-authors">
              <h2 id="h-authors">{t('year.topAuthors')}</h2>
              <ol>
                {review.topAuthors.map((a) => (
                  <li key={a.name}>
                    {a.name} <span className="muted">· {t('year.booksN', { n: String(a.books) })}</span>
                  </li>
                ))}
              </ol>
            </section>
          )}
          {review.finished.length > 0 && (
            <section aria-labelledby="h-finished">
              <h2 id="h-finished">{t('year.finished')}</h2>
              <ol className="year-books">
                {review.finished.map((b, i) => (
                  <li key={`${b.workId}-${i}`}>
                    <a href={href.work(b.workId)}>{b.title}</a>
                    {b.authors.length > 0 && <span className="muted"> · {b.authors.join(', ')}</span>}
                    <span className="muted"> · {shortDate(b.finishedAt)}</span> <Stars value={b.rating} />
                    {b.favourite && <span className="fav-mark"> {t('journal.favourited')}</span>}
                  </li>
                ))}
              </ol>
            </section>
          )}
        </>
      )}
    </article>
  )
}
