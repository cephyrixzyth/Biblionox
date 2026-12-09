import type { About, BiblionoxClient, SessionUser } from '@biblionox/api-client'
import type { Theme } from '@biblionox/ui'
import { useEffect, useMemo, useState } from 'react'
import { CommandPalette, type Command } from './components/CommandPalette'
import { AppContext } from './context'
import { t, type StringKey } from './i18n'
import { flushQueue } from './lib/progress'
import { Book } from './pages/Book'
import { Home } from './pages/Home'
import { Library } from './pages/Library'
import { Login } from './pages/Login'
import { MiniPlayer, PlayerProvider } from './player/Player'
import { ReaderPage } from './readers/ReaderPage'
import { TOOL_PAGES } from './tools'
import { href, navigate, useRoute, type Route } from './router'
import { clearSession, createClient, saveSession, storedUser } from './session'
import { applyTheme, initialTheme, THEMES } from './theme'

const NAV: { id: string; label: StringKey }[] = [
  { id: 'home', label: 'nav.home' },
  { id: 'library', label: 'nav.library' },
  { id: 'series', label: 'nav.series' },
  { id: 'authors', label: 'nav.authors' },
  { id: 'shelves', label: 'nav.shelves' },
  { id: 'physical', label: 'nav.physical' },
  { id: 'wanted', label: 'nav.wanted' },
  { id: 'requests', label: 'nav.requests' },
  { id: 'downloads', label: 'nav.downloads' },
  { id: 'stores', label: 'nav.stores' },
  { id: 'browse', label: 'nav.browse' },
  { id: 'following', label: 'nav.following' },
  { id: 'pull-list', label: 'nav.pullList' },
  { id: 'arcs', label: 'nav.arcs' },
  { id: 'inbox', label: 'nav.inbox' },
  { id: 'health', label: 'nav.health' },
  { id: 'annotations', label: 'nav.annotations' },
  { id: 'sources', label: 'nav.sources' },
  { id: 'admin', label: 'nav.admin' }
]

function navId(route: Route) {
  if (route.name === 'page') return route.page
  if (route.name === 'work' || route.name === 'read') return 'library'
  return route.name
}

export function App({ client: given }: { client?: BiblionoxClient }) {
  const client = useMemo(() => given ?? createClient(), [given])
  const [theme, setTheme] = useState<Theme>(initialTheme)
  const [user, setUser] = useState<SessionUser | null>(storedUser)
  const [about, setAbout] = useState<About | null>(null)
  const [online, setOnline] = useState<boolean | null>(null)
  const [palette, setPalette] = useState(false)
  const route = useRoute()

  useEffect(() => {
    applyTheme(theme)
    localStorage.setItem('theme', theme)
  }, [theme])

  useEffect(() => {
    const check = () =>
      client.about().then(
        (a) => {
          setAbout(a)
          setOnline(true)
          void flushQueue(client)
        },
        () => setOnline(false)
      )
    void check()
    window.addEventListener('online', check)
    return () => window.removeEventListener('online', check)
  }, [client])

  // A stored session may have expired; drop it when the server says so.
  useEffect(() => {
    if (user) client.me().catch((e: { status?: number }) => e.status === 401 && signOut())
  }, [client])

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPalette((p) => !p)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  function signOut() {
    clearSession(client)
    setUser(null)
  }

  const commands = useMemo<Command[]>(
    () => [
      ...NAV.map((n) => ({ id: `nav:${n.id}`, label: t(n.label), group: 'pages' as const, run: () => navigate(n.id === 'home' ? href.home() : href.page(n.id)) })),
      ...THEMES.map((th) => ({ id: `theme:${th}`, label: t('palette.theme', { name: t(`theme.${th}` as StringKey) }), group: 'actions' as const, run: () => setTheme(th) })),
      { id: 'signout', label: t('login.signOut'), group: 'actions' as const, run: signOut }
    ],
    []
  )

  if (!user) {
    return (
      <Login
        client={client}
        onSignedIn={(token, u) => {
          saveSession(client, token, u)
          setUser(u)
        }}
      />
    )
  }

  const current = navId(route)
  const reading = route.name === 'read'

  return (
    <AppContext.Provider value={{ client, user, signOut }}>
      <PlayerProvider>
        <div className={reading ? 'shell reading' : 'shell'}>
          <a className="skip" href="#main">
            {t('nav.skip')}
          </a>
          {!reading && (
            <header className="appbar">
              <span className="wordmark">{t('app.name')}</span>
              <div className="appbar-tools">
                <button onClick={() => setPalette(true)} aria-keyshortcuts="Control+K">
                  {t('nav.palette')}
                </button>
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
                <button onClick={signOut}>{t('login.signOut')}</button>
              </div>
            </header>
          )}
          {!reading && (
            <nav className="rail" aria-label="Main">
              <ul>
                {NAV.map((n) => (
                  <li key={n.id}>
                    <a className="navlink" href={n.id === 'home' ? href.home() : href.page(n.id)} aria-current={n.id === current ? 'page' : undefined}>
                      {t(n.label)}
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
          )}
          <main id="main" tabIndex={-1}>
            <Page route={route} />
          </main>
          <MiniPlayer />
          {!reading && (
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
          )}
        </div>
        <CommandPalette commands={commands} open={palette} onClose={() => setPalette(false)} />
      </PlayerProvider>
    </AppContext.Provider>
  )
}

function Page({ route }: { route: Route }) {
  switch (route.name) {
    case 'home':
      return <Home />
    case 'library':
      return <Library libraryId={route.id} />
    case 'work':
      return <Book id={route.id} />
    case 'read':
      return <ReaderPage key={`${route.workId}/${route.holdingId}/${route.readAlong ? 1 : 0}`} workId={route.workId} holdingId={route.holdingId} readAlong={route.readAlong} />
    case 'page': {
      const nav = NAV.find((n) => n.id === route.page)
      if (route.page === 'library') return <Library />
      const Tool = TOOL_PAGES[route.page]
      if (Tool)
        return (
          <>
            <h1>{nav ? t(nav.label) : route.page}</h1>
            <Tool />
          </>
        )
      return (
        <>
          <h1>{nav ? t(nav.label) : route.page}</h1>
          <p>{t('page.comingSoon')}</p>
        </>
      )
    }
  }
}
