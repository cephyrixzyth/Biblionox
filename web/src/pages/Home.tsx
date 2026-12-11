import type { ReadingGoal, ReadingStats, WorkSummary } from '@biblionox/api-client'
import { useEffect, useState } from 'react'
import { WorkCard } from '../components/WorkCard'
import { useApp } from '../context'
import { t } from '../i18n'
import { duration, localZone } from '../journal/format'
import { href } from '../router'

export function Home() {
  const { client } = useApp()
  const [cont, setCont] = useState<WorkSummary[] | null>(null)
  const [recent, setRecent] = useState<WorkSummary[] | null>(null)
  const [today, setToday] = useState<ReadingStats | null>(null)
  const [goals, setGoals] = useState<ReadingGoal[]>([])

  useEffect(() => {
    client.continueList().then((r) => setCont(r.works), () => setCont([]))
    client.works({ sort: 'added', limit: 18 }).then((r) => setRecent(r.works), () => setRecent([]))
    client.readingStats({ days: 1, tz: localZone() }).then(setToday, () => setToday(null))
    client.goals(localZone()).then((r) => setGoals(r.goals), () => setGoals([]))
  }, [client])
  const year = new Date().getFullYear()
  const bookGoal = goals.find((g) => g.metric === 'books' && g.year === year)
  const minuteGoal = goals.find((g) => g.metric === 'minutes')
  const todaySeconds = today ? today.totals.readSeconds + today.totals.listenSeconds : 0

  return (
    <>
      <h1>{t('home.title')}</h1>
      {today && (todaySeconds > 0 || today.streak.current > 0 || goals.length > 0) && (
        <p className="home-today">
          <a href={href.page('stats')}>
            {minuteGoal
              ? t('stats.minutesGoalProgress', { n: String(minuteGoal.progress), target: String(minuteGoal.target) })
              : t('home.today', { time: duration(todaySeconds) })}
          </a>
          {today.streak.current > 1 && <span> · {t('home.streak', { n: String(today.streak.current) })}</span>}
          {bookGoal && <span> · {t('stats.booksGoalProgress', { n: String(bookGoal.progress), target: String(bookGoal.target), year: String(year) })}</span>}
        </p>
      )}
      {cont && cont.length > 0 && (
        <section aria-labelledby="h-continue">
          <h2 id="h-continue">{t('home.continue')}</h2>
          <ul className="shelf">
            {cont.map((w) => (
              <WorkCard key={w.id} work={w} />
            ))}
          </ul>
        </section>
      )}
      {recent && recent.length > 0 && (
        <section aria-labelledby="h-recent">
          <h2 id="h-recent">{t('home.recent')}</h2>
          <ul className="shelf">
            {recent.map((w) => (
              <WorkCard key={w.id} work={w} />
            ))}
          </ul>
        </section>
      )}
      {recent && recent.length === 0 && <p>{t('home.empty')}</p>}
    </>
  )
}
