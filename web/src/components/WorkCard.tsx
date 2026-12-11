import type { WorkSummary } from '@biblionox/api-client'
import type { ReactNode } from 'react'
import { t, type StringKey } from '../i18n'
import { Stars } from '../journal/Stars'
import { href } from '../router'

/** A stable colour per title, for covers until cover art arrives. */
export function coverHue(id: string): number {
  let h = 0
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) % 360
  return h
}

export function Cover({ work, size = 'md' }: { work: Pick<WorkSummary, 'id' | 'title'>; size?: 'md' | 'lg' }) {
  return (
    <div className={`cover cover-${size}`} style={{ ['--hue' as string]: coverHue(work.id) }} aria-hidden="true">
      <span>{work.title}</span>
    </div>
  )
}

export function FormatChips({ formats }: { formats: string[] }) {
  return (
    <ul className="chips" aria-label={t('work.formats')}>
      {formats.map((f) => (
        <li key={f} className={`chip chip-${f}`}>
          {t(`format.${f}` as StringKey)}
        </li>
      ))}
    </ul>
  )
}

export function bestProgress(work: WorkSummary) {
  const all = Object.values(work.progress ?? {})
  return all.sort((a, b) => b.at.localeCompare(a.at))[0]
}

/** A book in a grid. Anything passed as children goes under it, such as a button to take it off a shelf. */
export function WorkCard({ work, children }: { work: WorkSummary; children?: ReactNode }) {
  const p = bestProgress(work)
  return (
    <li className="card">
      <a href={href.work(work.id)}>
        <Cover work={work} />
        <span className="card-title">{work.title}</span>
        {work.contributors.length > 0 && <span className="card-by">{work.contributors.map((c) => c.name).join(', ')}</span>}
      </a>
      {p && !p.finished && (
        <div className="bar" role="progressbar" aria-label={t('work.progressOf', { title: work.title })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(p.fraction * 100)}>
          <span style={{ width: `${p.fraction * 100}%` }} />
        </div>
      )}
      <FormatChips formats={work.formats} />
      {(work.mine?.rating != null || work.mine?.favourite) && (
        <span className="card-mine">
          <Stars value={work.mine.rating} />
          {work.mine.favourite && (
            <span className="fav-mark" title={t('journal.favourited')}>
              <span aria-hidden="true">♥</span>
              <span className="sr">{t('journal.favourited')}</span>
            </span>
          )}
        </span>
      )}
      {children}
    </li>
  )
}
