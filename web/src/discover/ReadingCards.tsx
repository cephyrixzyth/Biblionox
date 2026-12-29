import type { GoalCard, SeriesGapsCard, WeekCard, WorkSummary } from '@biblionox/api-client'
import { useEffect, useState } from 'react'
import { Cover } from '../components/WorkCard'
import { useApp } from '../context'
import { currentLocale, t } from '../i18n'
import { duration, localZone } from '../journal/format'
import { href } from '../router'
import './readingCards.css'

/** Asks once; a card that can't be filled stays away, like any empty row. */
function useCard<T>(ask: () => Promise<T>): T | null {
  const [data, setData] = useState<T | null>(null)
  useEffect(() => {
    let live = true
    ask().then(
      (d) => live && setData(d),
      () => undefined
    )
    return () => {
      live = false
    }
  }, [])
  return data
}
const byId = (works: WorkSummary[]) => new Map(works.map((w) => [w.id, w]))

/** At most this many empty places are drawn; the rest are given as a number. */
const EMPTY_SHOWN = 40
const COVERS_IN_DAY = 3

/** A Home card: the year's goal as a wall, with a cover for each book read and a place for each one left. */
export function GoalWall({ title }: { title: string }) {
  const { client } = useApp()
  const data: GoalCard | null = useCard(() => client.goalCard(localZone()))
  if (!data?.goal) return null
  const { target, progress, pace, year, workIds } = data.goal
  const works = byId(data.works)
  const left = Math.max(0, target - progress)
  const more = progress - workIds.length
  return (
    <section aria-labelledby="h-goal" className="home-row">
      <h2 id="h-goal">{title}</h2>
      <p className="card-line">
        <strong>{t(left ? 'cards.goal' : 'cards.goalDone', { n: String(progress), target: String(target), year: String(year) })}</strong>
        {left > 0 && pace !== null && <span className="muted">{t('cards.pace', { n: String(pace) })}</span>}
      </p>
      <ul className="goal-wall">
        {[...workIds].reverse().map((id, i) => {
          const w = works.get(id)
          return (
            // A book read twice this year has two places.
            <li key={`${id}-${i}`}>
              {w ? (
                <a href={href.work(id)} aria-label={w.title} title={w.title}>
                  <Cover work={w} size="sm" />
                </a>
              ) : (
                <span className="goal-kept" />
              )}
            </li>
          )
        })}
        {Array.from({ length: Math.min(left, EMPTY_SHOWN) }, (_, i) => (
          <li key={`empty-${i}`} className="goal-empty" aria-hidden="true" />
        ))}
      </ul>
      {(more > 0 || left > EMPTY_SHOWN) && <p className="muted">{[more > 0 && t('cards.more', { n: String(more) }), left > EMPTY_SHOWN && t('cards.left', { n: String(left) })].filter(Boolean).join(' · ')}</p>}
    </section>
  )
}

/** A Home card: what was read on each of the last seven days. */
export function YourWeek({ title }: { title: string }) {
  const { client } = useApp()
  const data: WeekCard | null = useCard(() => client.weekCard(localZone()))
  if (!data?.seconds) return null
  const works = byId(data.works)
  const change = data.seconds - data.lastWeek
  // Dates are the reader's own days, so they are named without moving them to another time zone.
  const name = (date: string, weekday: 'short' | 'long') => new Date(`${date}T12:00:00Z`).toLocaleDateString(currentLocale(), { weekday, timeZone: 'UTC' })
  return (
    <section aria-labelledby="h-week" className="home-row">
      <h2 id="h-week">{title}</h2>
      <p className="card-line">
        <strong>{t('cards.weekTotal', { time: duration(data.seconds) })}</strong>
        {data.lastWeek > 0 && <span className="muted">{Math.abs(change) < 60 ? t('cards.weekSame') : t(change > 0 ? 'cards.weekMore' : 'cards.weekLess', { time: duration(Math.abs(change)) })}</span>}
      </p>
      <ol className="week-days">
        {data.days.map((d) => {
          const books = d.workIds.flatMap((id) => works.get(id) ?? [])
          const day = name(d.date, 'long')
          return (
            <li key={d.date}>
              <span className="sr-only">
                {!d.seconds ? t('cards.dayNone', { day }) : books.length ? t('cards.dayBooks', { day, time: duration(d.seconds), titles: books.map((b) => b.title).join(', ') }) : t('cards.day', { day, time: duration(d.seconds) })}
              </span>
              <span className="week-stack" aria-hidden="true">
                {books.slice(0, COVERS_IN_DAY).map((b) => (
                  <Cover key={b.id} work={b} size="sm" />
                ))}
              </span>
              <span className="week-day" aria-hidden="true">
                {name(d.date, 'short')}
              </span>
              <span className="muted" aria-hidden="true">
                {d.seconds ? duration(d.seconds) : '–'}
              </span>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

/** A Home card: series you read from that have holes, with the missing numbers in their places. */
export function SeriesGaps({ title }: { title: string }) {
  const { client } = useApp()
  const data: SeriesGapsCard | null = useCard(() => client.seriesGapsCard())
  if (!data?.series.length) return null
  const works = byId(data.works)
  return (
    <section aria-labelledby="h-series-gaps" className="home-row">
      <h2 id="h-series-gaps">{title}</h2>
      <ul className="gap-series">
        {data.series.map((s) => (
          <li key={s.id}>
            <a href={href.person('series', s.id)}>
              <strong>{s.name}</strong>
              <span className="muted">{t('cards.missing', { numbers: s.gaps.join(', ') })}</span>
              <span className="gap-strip" aria-hidden="true">
                {s.places.map((place, i) => {
                  if ('missing' in place)
                    return (
                      <span key={i} className="gap-hole">
                        {place.missing}
                      </span>
                    )
                  const w = works.get(place.workId)
                  return w ? <Cover key={i} work={w} size="sm" /> : null
                })}
              </span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  )
}
