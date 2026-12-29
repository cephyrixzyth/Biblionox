import type { ReadingInsights } from '@biblionox/api-client'
import { useState } from 'react'
import { t, type StringKey } from '../i18n'
import { ins } from '../lib/insightsText'
import { languageName } from '../lib/languageName'
import { href } from '../router'
import { duration, shortDate } from './format'
import { hourName, monthTitle, weekdayName } from './months'
import './insights.css'

const VIEWS = ['genre', 'author', 'language', 'decade', 'format', 'hour', 'weekday'] as const
type View = (typeof VIEWS)[number]

function rows(data: ReadingInsights, view: View) {
  if (view === 'hour') return data.hours.map((seconds, h) => ({ name: hourName(h), seconds, finished: 0 }))
  if (view === 'weekday') return data.weekdays.map((seconds, d) => ({ name: weekdayName(d), seconds, finished: 0 }))
  const label = (name: string) => (view === 'language' ? languageName(name) : view === 'decade' ? ins('decade', { decade: name }) : view === 'format' ? t(`format.${name}` as StringKey) : name)
  return data.groups[view].map((r) => ({ ...r, name: label(r.name) }))
}

/** Reading time split by genre, author and more, or by when it happened. */
export function Breakdown({ data }: { data: ReadingInsights }) {
  const [view, setView] = useState<View>('genre')
  const list = rows(data, view)
  const max = Math.max(1, ...list.map((r) => r.seconds))
  return (
    <section aria-labelledby="h-where" className="breakdown">
      <h2 id="h-where">{ins('where')}</h2>
      <label>
        {ins('by')}{' '}
        <select value={view} onChange={(e) => setView(e.target.value as View)}>
          {VIEWS.map((v) => (
            <option key={v} value={v}>
              {ins(`by.${v}`)}
            </option>
          ))}
        </select>
      </label>
      {list.length === 0 ? (
        <p className="muted">{ins('none')}</p>
      ) : (
        <ul className="months">
          {list.map((r) => (
            <li key={r.name} aria-label={r.finished ? ins('row.finished', { name: r.name, time: duration(r.seconds), n: r.finished }) : ins('row', { name: r.name, time: duration(r.seconds) })}>
              <span className="month-name">{r.name}</span>
              <span className="month-bar">
                <span style={{ width: `${(r.seconds / max) * 100}%` }} />
              </span>
              <span className="muted">
                {r.seconds > 0 && duration(r.seconds)}
                {r.finished > 0 && ` · ${ins('finished', { count: r.finished })}`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** The best day, the longest sitting and the best month of all time. */
export function Records({ records }: { records: ReadingInsights['records'] }) {
  const { bestDay, longestSitting, bestMonth } = records
  if (!bestDay && !longestSitting && !bestMonth) return null
  return (
    <section aria-labelledby="h-records">
      <h2 id="h-records">{ins('records')}</h2>
      <dl className="stat-tiles">
        {bestDay && (
          <div>
            <dt>{ins('records.day')}</dt>
            <dd>{duration(bestDay.seconds)}</dd>
            <dd className="record-when">{shortDate(`${bestDay.date}T12:00:00`)}</dd>
          </div>
        )}
        {longestSitting && (
          <div>
            <dt>{ins('records.sitting')}</dt>
            <dd>{duration(longestSitting.seconds)}</dd>
            <dd className="record-when">
              {shortDate(`${longestSitting.date}T12:00:00`)}
              {longestSitting.workId && (
                <>
                  {' · '}
                  <a href={href.work(longestSitting.workId)}>{longestSitting.title}</a>
                </>
              )}
            </dd>
          </div>
        )}
        {bestMonth && (
          <div>
            <dt>{ins('records.month')}</dt>
            <dd>{ins('records.books', { count: bestMonth.finished })}</dd>
            <dd className="record-when">
              <a href={href.page(`month/${bestMonth.month}`)}>{monthTitle(bestMonth.month)}</a>
            </dd>
          </div>
        )}
      </dl>
    </section>
  )
}
