import type { WorkRules } from '@biblionox/api-client'
import { X } from 'lucide-react'
import type { ReactNode } from 'react'
import { t, type StringKey } from '../i18n'
import { languageName } from '../lib/languageName'
import { ways } from '../lib/waysText'
import { useFacets } from './facets'
import './filters.css'

const NAMED = ['genres', 'tags', 'publishers', 'languages'] as const

/** How many filters are on. The search words, the library and the order are not counted. */
export const filterCount = (rules: WorkRules): number =>
  Object.entries(rules).reduce((n, [k, v]) => (v === undefined || ['q', 'libraryId', 'sort'].includes(k) ? n : n + (Array.isArray(v) ? v.length : 1)), 0)

/** Every filter that is on, each as a button that takes it off. `children` stands at the end of the row. */
export function ActiveFilters({ rules, onChange, children }: { rules: WorkRules; onChange: (r: WorkRules) => void; children?: ReactNode }) {
  const facets = useFacets(NAMED.some((k) => rules[k]?.length))
  const chips: { id: string; name: string; without: Partial<WorkRules> }[] = []
  const add = (key: keyof WorkRules, name: string) => chips.push({ id: key, name, without: { [key]: undefined } })
  const labelled = (label: string, value: string | number) => t('filters.labelled', { label, value: String(value) })

  if (rules.format) add('format', t(`format.${rules.format}` as StringKey))
  if (rules.status) add('status', t(`shelves.status.${rules.status}` as StringKey))
  if (rules.minRating) add('minRating', t('shelves.atLeastStars', { n: String(rules.minRating) }))
  if (rules.favourite) add('favourite', t('shelves.favouritesOnly'))
  if (rules.addedWithinDays) add('addedWithinDays', labelled(t('shelves.added'), t('shelves.addedWithin', { days: String(rules.addedWithinDays) })))
  if (rules.authorId) add('authorId', t('filters.oneAuthor'))
  if (rules.seriesId) add('seriesId', t('filters.oneSeries'))
  for (const key of NAMED) {
    for (const value of rules[key] ?? []) {
      const rest = rules[key]!.filter((x) => x !== value)
      const name = key === 'languages' ? languageName(value) : (facets?.[key].find((o) => o.value === value)?.name ?? value)
      chips.push({ id: `${key}:${value}`, name, without: { [key]: rest.length ? rest : undefined } })
    }
  }
  if (rules.yearFrom) add('yearFrom', labelled(t('filters.yearFrom'), rules.yearFrom))
  if (rules.yearTo) add('yearTo', labelled(t('filters.yearTo'), rules.yearTo))
  if (rules.ddc) add('ddc', labelled(ways('classes.ddc'), rules.ddc))
  if (rules.lcc) add('lcc', labelled(ways('classes.lcc'), rules.lcc))
  if (!chips.length && !children) return null

  return (
    <div className="active-filters">
      {chips.length > 0 && (
        <ul aria-label={t('filters.active')}>
          {chips.map((c) => (
            <li key={c.id}>
              <button type="button" className="filter-chip" aria-label={t('filters.drop', { name: c.name })} onClick={() => onChange({ ...rules, ...c.without })}>
                {c.name} <X size={14} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {chips.length > 1 && (
        <button type="button" className="link" onClick={() => onChange({ q: rules.q, libraryId: rules.libraryId, sort: rules.sort })}>
          {t('filters.clear')}
        </button>
      )}
      {children}
    </div>
  )
}
