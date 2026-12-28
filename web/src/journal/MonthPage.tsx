import type { ReadingInsights } from '@biblionox/api-client'
import { useContext, useEffect, useState } from 'react'
import { Cover } from '../components/WorkCard'
import { AppContext } from '../context'
import { t } from '../i18n'
import { ins } from '../lib/insightsText'
import { href } from '../router'
import { api } from '../tools/api'
import { Breakdown } from './Breakdown'
import { duration, localZone } from './format'
import { saveMonthPicture } from './monthPicture'
import { monthDays, monthOf, monthRange, monthTitle, stepMonth, weekdayName } from './months'
import './insights.css'

/** One month: how it compares with the last, its finished books on a calendar, and where the time went. */
export function MonthPage({ month }: { month: string }) {
  const client = useContext(AppContext)?.client
  const [data, setData] = useState<ReadingInsights | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    api<ReadingInsights>(`/journal/insights?${new URLSearchParams({ ...monthRange(month), tz: localZone() })}`).then(
      (r) => live && setData(r),
      (e: Error) => live && setError(e.message)
    )
    return () => {
      live = false
    }
  }, [month])

  const days = monthDays(month)
  const weeks = Array.from({ length: Math.ceil(days.length / 7) }, (_, i) => Array.from({ length: 7 }, (_, d) => days[i * 7 + d] ?? null))
  const next = stepMonth(month, 1)
  const change = (now: number, before: number, time = false) => {
    const by = Math.abs(now - before)
    if (!by) return ins('month.same')
    if (time) return ins(now > before ? 'month.moreTime' : 'month.lessTime', { n: duration(by) })
    return ins(now > before ? 'month.more' : 'month.fewer', { n: by })
  }
  const tile = (label: string, value: string | number, note: string) => (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
      <dd className="record-when">{note}</dd>
    </div>
  )

  return (
    <article className="month">
      <h1>{monthTitle(month)}</h1>
      <nav className="month-nav" aria-label={monthTitle(month)}>
        <a className="button" href={href.page(`month/${stepMonth(month, -1)}`)}>
          ← {monthTitle(stepMonth(month, -1))}
        </a>
        {next <= monthOf(new Date()) && (
          <a className="button" href={href.page(`month/${next}`)}>
            {monthTitle(next)} →
          </a>
        )}
      </nav>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!data ? (
        !error && <p aria-busy="true">{t('reader.loading')}</p>
      ) : data.totals.seconds === 0 && data.totals.finished === 0 ? (
        <p>{ins('month.empty')}</p>
      ) : (
        <>
          <dl className="stat-tiles">
            {tile(ins('month.time'), duration(data.totals.seconds), change(data.totals.seconds, data.before.seconds, true))}
            {tile(ins('month.finished'), data.totals.finished, change(data.totals.finished, data.before.finished))}
            {tile(ins('month.days'), data.totals.activeDays, change(data.totals.activeDays, data.before.activeDays))}
          </dl>
          <table className="month-calendar">
            <caption>{ins('month.calendar')}</caption>
            <thead>
              <tr>
                {Array.from({ length: 7 }, (_, d) => (
                  <th key={d} scope="col" abbr={weekdayName(d)}>
                    {weekdayName(d, 'short')}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {weeks.map((week, i) => (
                <tr key={i}>
                  {week.map((day, d) => (
                    <td key={d}>
                      {day && <span className="month-day">{Number(day.slice(8))}</span>}
                      {data.finished
                        .filter((f) => f.date === day)
                        .map((f, n) => (
                          <a key={n} href={href.work(f.workId)} aria-label={f.title} title={f.title}>
                            <Cover work={{ id: f.workId, title: f.title }} size="sm" />
                          </a>
                        ))}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <p>
            <button type="button" onClick={() => void saveMonthPicture(month, data, (f) => client?.fileUrl(f) ?? f.url).catch(() => setError(ins('month.failed')))}>
              {ins('month.save')}
            </button>
          </p>
          {data.totals.seconds > 0 && <Breakdown data={data} />}
        </>
      )}
    </article>
  )
}
