import type { WorkSummary } from '@biblionox/api-client'
import { BookOpen, Headphones, BookOpenText, Package, Cloud, type LucideIcon } from 'lucide-react'
import { useContext, useState, type ReactNode } from 'react'
import { AppContext } from '../context'
import { t, type StringKey } from '../i18n'
import { Stars } from '../journal/Stars'
import { href } from '../router'

/** A stable colour per title, for covers until cover art arrives. */
export function coverHue(id: string): number {
  let h = 0
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) % 360
  return h
}

const COVER_WIDTH = { sm: 240, md: 240, lg: 480 } as const
// Covers that failed once this visit aren't asked for again on every page.
const missing = new Set<string>()

/**
 * The book's cover picture. Until it loads, or when the book has none, a coloured card with the
 * title stands in, so the grid never shows blank holes.
 */
export function Cover({ work, size = 'md' }: { work: Pick<WorkSummary, 'id' | 'title'> & { coverUrl?: string; contributors?: WorkSummary['contributors'] }; size?: 'sm' | 'md' | 'lg' }) {
  const client = useContext(AppContext)?.client
  const base = work.coverUrl ?? `/api/v2/works/${encodeURIComponent(work.id)}/cover`
  const url = `${base}${base.includes('?') ? '&' : '?'}w=${COVER_WIDTH[size]}`
  const [state, setState] = useState<'loading' | 'shown' | 'none'>(!client || missing.has(base) ? 'none' : 'loading')
  const by = work.contributors?.[0]?.name
  return (
    <div className={`cover cover-${size} cover-${state}`} style={{ ['--hue' as string]: coverHue(work.id) }} aria-hidden="true">
      {state !== 'shown' && (
        <span className="cover-text">
          <span className="cover-title">{work.title}</span>
          {by && <span className="cover-by">{by}</span>}
        </span>
      )}
      {state !== 'none' && (
        <img
          src={client!.fileUrl({ url })}
          alt=""
          loading="lazy"
          decoding="async"
          onLoad={() => setState('shown')}
          onError={() => {
            missing.add(base)
            setState('none')
          }}
        />
      )}
    </div>
  )
}

/** The cover, blurred and faded, behind the top of a book's page. */
export function CoverBackdrop({ work }: { work: Pick<WorkSummary, 'id'> & { coverUrl?: string } }) {
  const client = useContext(AppContext)?.client
  const base = work.coverUrl ?? `/api/v2/works/${encodeURIComponent(work.id)}/cover`
  const [ok, setOk] = useState(!missing.has(base))
  if (!ok || !client) return null
  return (
    <div className="backdrop" aria-hidden="true">
      <img src={client.fileUrl({ url: `${base}${base.includes('?') ? '&' : '?'}w=240` })} alt="" onError={() => setOk(false)} />
    </div>
  )
}

const FORMAT_ICONS: Record<string, LucideIcon> = { ebook: BookOpen, audiobook: Headphones, comic: BookOpenText, physical: Package, store: Cloud }

/** Small marks on a cover for each kind of copy there is. */
export function FormatBadges({ formats }: { formats: string[] }) {
  if (!formats.length) return null
  return (
    <ul className="badges" aria-label={t('work.formats')}>
      {formats.map((f) => {
        const Icon = FORMAT_ICONS[f] ?? BookOpen
        return (
          <li key={f} className={`badge badge-${f}`} title={t(`format.${f}` as StringKey)}>
            <Icon size={13} strokeWidth={2} aria-hidden="true" />
            <span className="sr">{t(`format.${f}` as StringKey)}</span>
          </li>
        )
      })}
    </ul>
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

/** While books are being selected: whether this one is, its place in the order chosen, and how to change that. */
export interface PickState {
  order: number
  toggle: (range: boolean) => void
}

/** A link to the book, or, while selecting, a button that picks it. */
function Target({ work, pick, children }: { work: WorkSummary; pick?: PickState; children: ReactNode }) {
  if (!pick) return <a href={href.work(work.id)}>{children}</a>
  return (
    <button type="button" className="pick-target" aria-pressed={pick.order > 0} onClick={(e) => pick.toggle(e.shiftKey)}>
      {pick.order > 0 && (
        <span className="pick-order" aria-hidden="true">
          {pick.order}
        </span>
      )}
      {children}
    </button>
  )
}

/** A book in a grid. Anything passed as children goes under it, such as a button to take it off a shelf. */
export function WorkCard({ work, children, pick }: { work: WorkSummary; children?: ReactNode; pick?: PickState }) {
  const p = bestProgress(work)
  const position = work.series[0]?.position
  return (
    <li className="card">
      <Target work={work} pick={pick}>
        <span className="card-art">
          <Cover work={work} />
          <FormatBadges formats={work.formats} />
          {p?.finished && <span className="card-done">{t('work.finished')}</span>}
          {p && !p.finished && (
            <span className="bar on-cover" role="progressbar" aria-label={t('work.progressOf', { title: work.title })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(p.fraction * 100)}>
              <span style={{ width: `${p.fraction * 100}%` }} />
            </span>
          )}
        </span>
        <span className="card-title">{work.title}</span>
        {work.contributors.length > 0 && <span className="card-by">{work.contributors.map((c) => c.name).join(', ')}</span>}
        {position && work.series[0] && <span className="card-series">{t('work.seriesPosition', { name: work.series[0].name, n: position })}</span>}
      </Target>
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

/** A book as a row, for the list view. */
export function WorkRow({ work, pick }: { work: WorkSummary; pick?: PickState }) {
  const p = bestProgress(work)
  return (
    <li className="work-row">
      <Target work={work} pick={pick}>
        <Cover work={work} size="sm" />
        <span className="row-main">
          <span className="card-title">{work.title}</span>
          {work.contributors.length > 0 && <span className="card-by">{work.contributors.map((c) => c.name).join(', ')}</span>}
          {work.series[0] && <span className="card-series">{work.series[0].position ? t('work.seriesPosition', { name: work.series[0].name, n: work.series[0].position }) : work.series[0].name}</span>}
        </span>
        <FormatChips formats={work.formats} />
        <span className="row-progress muted">{p ? (p.finished ? t('work.finished') : `${Math.round(p.fraction * 100)}%`) : ''}</span>
      </Target>
    </li>
  )
}
