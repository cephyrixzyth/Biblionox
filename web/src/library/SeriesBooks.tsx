import type { PersonDetail, RequestInput, WorkSummary } from '@biblionox/api-client'
import { useState } from 'react'
import { WorkCard } from '../components/WorkCard'
import { useApp } from '../context'
import { t } from '../i18n'
import { href } from '../router'
import './series.css'

/** The format most of the series is in, which is the one a missing book is asked for in. */
export function seriesFormat(works: Pick<WorkSummary, 'formats'>[]): RequestInput['format'] {
  const count = (f: RequestInput['format']) => works.filter((w) => w.formats.includes(f)).length
  return (['ebook', 'audiobook', 'comic'] as const).reduce((best, f) => (count(f) > count(best) ? f : best), 'ebook' as RequestInput['format'])
}

/** The books with the missing numbers in their places: each gap goes before the first book numbered after it. */
export function withGaps<T extends { id: string; series: { id?: string; position?: string | null }[] }>(works: T[], gaps: number[], seriesId: string): (T | number)[] {
  const left = [...gaps]
  const out: (T | number)[] = []
  for (const w of works) {
    const at = Number.parseFloat((w.series.find((s) => s.id === seriesId) ?? w.series[0])?.position ?? '')
    while (left.length && (!Number.isFinite(at) || left[0] < at)) out.push(left.shift()!)
    out.push(w)
  }
  return [...out, ...left]
}

/** A series in reading order: how far you are, what is next, and the numbers that are missing. */
export function SeriesBooks({ series }: { series: PersonDetail }) {
  const { client, user } = useApp()
  const progress = series.progress!
  const next = series.works.find((w) => w.id === progress.next)
  // Whoever can send a request can ask for a missing one.
  const mayAsk = user.role !== 'guest' && !user.kidsMode
  const [asked, setAsked] = useState<number[]>([])
  const [busy, setBusy] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function ask(n: number) {
    setBusy(n)
    setError(null)
    const title = `${series.name} ${n}`
    const author = series.works.flatMap((w) => w.contributors).find((c) => c.role === 'author' || c.role === 'writer')?.name
    try {
      await client.createRequest({ format: seriesFormat(series.works), title, author, candidate: { title, ...(author ? { authors: [author] } : {}), series: [{ name: series.name, position: String(n) }] } })
      setAsked((list) => [...list, n])
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      {progress.total > 0 && (
        <div className="series-progress">
          <span>{t('series.readOf', { read: progress.read, total: progress.total })}</span>
          {next && (
            <a className="button primary" href={href.work(next.id)}>
              {t('series.next', { title: next.title })}
            </a>
          )}
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <ul className="grid">
        {withGaps(series.works, progress.gaps, series.id).map((item) =>
          typeof item === 'number' ? (
            <li key={`gap-${item}`} className="card series-gap">
              <span className="series-hole" aria-hidden="true">
                {item}
              </span>
              <span className="card-by">{t('series.missing', { n: item })}</span>
              {mayAsk && (
                <button type="button" disabled={busy !== null || asked.includes(item)} onClick={() => ask(item)} aria-label={asked.includes(item) ? undefined : t('series.wantNamed', { name: series.name, n: item })}>
                  {t(asked.includes(item) ? 'series.asked' : 'series.want')}
                </button>
              )}
            </li>
          ) : (
            <WorkCard key={item.id} work={item} />
          )
        )}
      </ul>
    </>
  )
}
