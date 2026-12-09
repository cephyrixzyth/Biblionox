import { useState } from 'react'
import { href } from '../router'
import { api } from '../tools/api'
import { Notice, RequireSignIn, Section, useLoad } from '../tools/ui'
import { c, day, radarText, type ComicsKey } from './strings'
import type { Chapter } from './types'
import './comics.css'

interface PullList {
  week: string
  start: string
  previous: string
  next: string
  chapters: (Chapter & { series: string; coverUrl: string | null; at: string })[]
  expected: { followId: string; series: string; expectedAt: string; state: 'expected' | 'due' | 'late'; usualWeekday: number | null; intervalDays: number | null }[]
  issues: { id: string; workId: string; title: string; authors: string[]; releaseDate: string | null; status: string }[]
}

/** This week's chapters and issues: out already, expected, and wanted. */
export function PullListPage() {
  const [week, setWeek] = useState<string | null>(null)
  const { data, error } = useLoad(() => api<PullList>(`/comics/pull-list${week ? `?week=${week}` : ''}`), [week])
  return (
    <RequireSignIn>
      {error && <Notice message={{ text: error, error: true }} />}
      {data && (
        <>
          <div className="tools-row">
            <button onClick={() => setWeek(data.previous)}>{c('pull.previous')}</button>
            <strong>{c('pull.title', { date: new Date(data.start).toLocaleDateString() })}</strong>
            <button onClick={() => setWeek(data.next)}>{c('pull.next')}</button>
            {week && <button onClick={() => setWeek(null)}>{c('pull.thisWeek')}</button>}
          </div>
          <Section title={c('pull.out')}>
            {!data.chapters.length ? (
              <p>{c('pull.empty')}</p>
            ) : (
              <ul className="comics-chapters">
                {data.chapters.map((ch) => (
                  <li key={ch.id} className={`comics-chapter comics-status-${ch.status}`}>
                    <a href={`#/following/${encodeURIComponent(ch.followId)}`}>{ch.series}</a>
                    <span>{ch.name}</span>
                    {ch.scanlator && <span className="tools-muted">{ch.scanlator}</span>}
                    <span className="tools-muted">{day(ch.at)}</span>
                    <span className="comics-badge">{c(`chapter.status.${ch.status}` as ComicsKey)}</span>
                    {ch.status === 'downloaded' && ch.workId && ch.holdingId && <a href={href.read(ch.workId, ch.holdingId)}>{c('following.read')}</a>}
                  </li>
                ))}
              </ul>
            )}
          </Section>
          <Section title={c('pull.expected')}>
            {!data.expected.length ? (
              <p>{c('pull.empty')}</p>
            ) : (
              <ul className="tools-list">
                {data.expected.map((e) => (
                  <li key={e.followId}>
                    <a href={`#/following/${encodeURIComponent(e.followId)}`}>{e.series}</a> · {radarText({ ...e })}
                  </li>
                ))}
              </ul>
            )}
          </Section>
          {!!data.issues.length && (
            <Section title={c('pull.issues')}>
              <ul className="tools-list">
                {data.issues.map((i) => (
                  <li key={i.id}>
                    <a href={href.work(i.workId)}>{i.title}</a> · {day(i.releaseDate)}
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </>
      )}
    </RequireSignIn>
  )
}
