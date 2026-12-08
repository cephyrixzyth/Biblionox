import { BiblionoxClient, type About } from '@biblionox/api-client'
import { useEffect, useState } from 'react'
import { t, type StringKey } from './i18n'
import { applyTheme, initialTheme, THEMES } from './theme'
import type { Theme } from '@biblionox/ui'

const NAV: { id: string; label: StringKey }[] = [
  { id: 'home', label: 'nav.home' },
  { id: 'library', label: 'nav.library' },
  { id: 'series', label: 'nav.series' },
  { id: 'authors', label: 'nav.authors' },
  { id: 'shelves', label: 'nav.shelves' },
  { id: 'physical', label: 'nav.physical' },
  { id: 'requests', label: 'nav.requests' },
  { id: 'inbox', label: 'nav.inbox' },
  { id: 'health', label: 'nav.health' },
  { id: 'admin', label: 'nav.admin' }
]

export function App({ client = new BiblionoxClient(window.location.origin) }: { client?: BiblionoxClient }) {
  const [theme, setTheme] = useState<Theme>(initialTheme)
  const [page, setPage] = useState('home')
  const [about, setAbout] = useState<About | null>(null)
  const [online, setOnline] = useState<boolean | null>(null)

  useEffect(() => {
    applyTheme(theme)
    localStorage.setItem('theme', theme)
  }, [theme])

  useEffect(() => {
    client
      .about()
      .then((a) => {
        setAbout(a)
        setOnline(true)
      })
      .catch(() => setOnline(false))
  }, [client])

  const current = NAV.find((n) => n.id === page) ?? NAV[0]

  return (
    <div className="shell">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="appbar">
        <span className="wordmark">{t('app.name')}</span>
        <label className="theme">
          {t('theme.label')}
          <select value={theme} onChange={(e) => setTheme(e.target.value as Theme)}>
            {THEMES.map((th) => (
              <option key={th} value={th}>
                {t(`theme.${th}` as StringKey)}
              </option>
            ))}
          </select>
        </label>
      </header>
      <nav className="rail" aria-label="Main">
        <ul>
          {NAV.map((n) => (
            <li key={n.id}>
              <button aria-current={n.id === page ? 'page' : undefined} onClick={() => setPage(n.id)}>
                {t(n.label)}
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <main id="main" tabIndex={-1}>
        <h1>{page === 'home' ? t('home.title') : t(current.label)}</h1>
        <p>{page === 'home' ? t('home.empty') : t('page.comingSoon')}</p>
      </main>
      <footer className="status" role="status">
        {online === null ? null : online ? t('status.connected') : t('status.offline')}
        {about && (
          <>
            {' · '}
            {t('about.license', { license: about.license })}
            {about.source && (
              <>
                {' · '}
                <a href={about.source}>{t('about.source')}</a>
              </>
            )}
          </>
        )}
      </footer>
    </div>
  )
}
