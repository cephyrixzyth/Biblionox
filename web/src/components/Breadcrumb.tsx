import type { LibrarySummary } from '@biblionox/api-client'
import { monthTitle } from '../journal/months'
import { ChevronRight } from 'lucide-react'
import { t } from '../i18n'
import { useCrumbTitle } from '../lib/crumb'
import { href, type Route } from '../router'
import { linkFor, NAV_GROUPS, navId, TOP_ITEMS } from './Sidebar'

interface Crumb {
  label: string
  href?: string
}

/** The menu section, the page, and what is open on it. */
export function trail(route: Route, libraries: LibrarySummary[], title: string | null): Crumb[] {
  const id = navId(route)
  const top = TOP_ITEMS.find((n) => n.id === id)
  if (route.name === 'library' && route.id) {
    const name = libraries.find((l) => l.id === route.id)?.name
    return [{ label: t('nav.library'), href: href.library() }, ...(name ? [{ label: name }] : [])]
  }
  const group = top ? undefined : NAV_GROUPS.find((g) => g.items.some((n) => n.id === id))
  const item = top ?? group?.items.find((n) => n.id === id)
  if (!item) return []
  // A page inside another, such as a book in the library, links back to it.
  const inside = !['home', 'library', 'search', 'page'].includes(route.name)
  return [
    ...(group ? [{ label: t(group.label) }] : []),
    { label: t(item.label), href: inside ? linkFor(id) : undefined },
    ...(inside && route.name === 'year' ? [{ label: String(route.year) }] : inside && route.name === 'month' ? [{ label: monthTitle(route.month) }] : inside && title ? [{ label: title }] : [])
  ]
}

export function Breadcrumb({ route, libraries }: { route: Route; libraries: LibrarySummary[] }) {
  const crumbs = trail(route, libraries, useCrumbTitle())
  if (!crumbs.length) return null
  return (
    <nav className="breadcrumb" aria-label={t('nav.breadcrumb')}>
      <ol>
        {crumbs.map((c, i) => (
          <li key={i} aria-current={i === crumbs.length - 1 ? 'page' : undefined}>
            {i > 0 && <ChevronRight size={13} aria-hidden="true" />}
            {c.href ? <a href={c.href}>{c.label}</a> : <span>{c.label}</span>}
          </li>
        ))}
      </ol>
    </nav>
  )
}
