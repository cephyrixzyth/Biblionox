import type { About, BiblionoxClient, SessionUser } from '@biblionox/api-client'
import type { Theme } from '@biblionox/ui'
import { useEffect, useMemo, useState, type ComponentType } from 'react'
import { CommandPalette, type Command } from './components/CommandPalette'
import { ErrorBoundary } from './components/ErrorBoundary'
import { AppContext } from './context'
import { currentLocale, t, type StringKey } from './i18n'
import { applyEink, stopSync, syncPrefs } from './lib/prefs'
import { flushQueue } from './lib/progress'
import { Book } from './pages/Book'
import { Home } from './pages/Home'
import { Library } from './pages/Library'
import { Login } from './pages/Login'
import { MiniPlayer, PlayerProvider } from './player/Player'
import { ReaderPage } from './readers/ReaderPage'
import { AccountPage } from './account/AccountPage'
import { AdminPage } from './admin/AdminPage'
import { api, SIGNED_OUT_EVENT } from './tools/api'
import { DevicesPage } from './devices/DevicesPage'
import { changeLanguage, PreferencesPage } from './prefs/PreferencesPage'
import { VocabularyPage } from './vocab/VocabularyPage'
import { Person, PeopleList } from './pages/People'
import { Shelf, ShelvesPage } from './shelves/Shelves'
import { Playlist, PlaylistsPage } from './playlists/Playlists'
import { PodcastShowPage, PodcastsPage } from './podcasts/Podcasts'
import { StatsPage, YearPage } from './journal/StatsPage'
import { NotificationBell, NotificationsPage } from './notify/Notifications'
import { SearchPage } from './search/SearchPage'
import { TOOL_PAGES } from './tools'
import { href, navigate, NAVIGATE_EVENT, useRoute, type Route } from './router'
import { clearSession, createClient, saveSession, storedUser } from './session'
import { applyTheme, initialTheme, THEMES } from './theme'

type NavItem = { id: string; label: StringKey; adminOnly?: boolean; inKidsMode?: boolean }
// The menu in groups, reader words first; the tidying and server pages are for admins only.
const NAV_GROUPS: { label: StringKey; items: NavItem[] }[] = [
  {
    label: 'navgroup.read',
    items: [
      { id: 'home', label: 'nav.home', inKidsMode: true },
      { id: 'search', label: 'nav.search', inKidsMode: true },
      { id: 'library', label: 'nav.library', inKidsMode: true },
      { id: 'series', label: 'nav.series', inKidsMode: true },
      { id: 'authors', label: 'nav.authors', inKidsMode: true },
      { id: 'shelves', label: 'nav.shelves', inKidsMode: true },
      { id: 'playlists', label: 'nav.playlists' },
      { id: 'podcasts', label: 'nav.podcasts' },
      { id: 'stats', label: 'nav.stats' },
      { id: 'physical', label: 'nav.physical' },
      { id: 'annotations', label: 'nav.annotations' },
      { id: 'vocabulary', label: 'nav.vocabulary' },
      { id: 'devices', label: 'nav.devices' },
      { id: 'notifications', label: 'nav.notifications' },
      { id: 'preferences', label: 'nav.preferences' },
      { id: 'trackers', label: 'nav.trackers' }
    ]
  },
  {
    label: 'navgroup.get',
    items: [
      { id: 'wanted', label: 'nav.wanted' },
      { id: 'requests', label: 'nav.requests' },
      { id: 'downloads', label: 'nav.downloads' },
      { id: 'stores', label: 'nav.stores' }
    ]
  },
  {
    label: 'navgroup.comics',
    items: [
      { id: 'browse', label: 'nav.browse' },
      { id: 'following', label: 'nav.following' },
      { id: 'pull-list', label: 'nav.pullList' },
      { id: 'arcs', label: 'nav.arcs' }
    ]
  },
  {
    label: 'navgroup.manage',
    items: [
      { id: 'inbox', label: 'nav.inbox', adminOnly: true },
      { id: 'health', label: 'nav.health', adminOnly: true },
      { id: 'sources', label: 'nav.sources', adminOnly: true },
      { id: 'admin', label: 'nav.admin', adminOnly: true },
      { id: 'account', label: 'nav.account' }
    ]
  }
]
const NAV: NavItem[] = NAV_GROUPS.flatMap((g) => g.items)

/** Whether a menu item shows for this person. Kids mode keeps only the reading pages. */
const showItem = (n: NavItem, user: SessionUser | null) => (!n.adminOnly || user?.role === 'admin') && (!user?.kidsMode || !!n.inKidsMode)

function navId(route: Route) {
  if (route.name === 'page') return route.page
  if (route.name === 'work' || route.name === 'read') return 'library'
  if (route.name === 'person') return route.kind
  if (route.name === 'shelf') return 'shelves'
  if (route.name === 'playlist') return 'playlists'
  if (route.name === 'podcast') return 'podcasts'
  if (route.name === 'year') return 'stats'
  if (route.name === 'search') return 'search'
  return route.name
}

export function App({ client: given }: { client?: BiblionoxClient }) {
  const client = useMemo(() => given ?? createClient(), [given])
  const [theme, setTheme] = useState<Theme>(initialTheme)
  const [user, setUser] = useState<SessionUser | null>(storedUser)
  const [about, setAbout] = useState<About | null>(null)
  const [online, setOnline] = useState<boolean | null>(null)
  const [palette, setPalette] = useState(false)
  // Each person can hide podcasts from their menu.
  const [podcastsOn, setPodcastsOn] = useState(true)
  const route = useRoute()

  // Pages scroll inside <main>. A new page starts at the top; going back returns to where it was.
  useEffect(() => {
    const places = new Map<string, number>()
    let here = window.location.hash
    // A click or a navigate() just before the address changes means a new page; an address that
    // changes by itself is Back or Forward.
    let intent = 0
    const main = () => document.getElementById('main')
    const onIntent = () => {
      intent = Date.now()
    }
    const onHash = () => {
      const box = main()
      const back = Date.now() - intent > 1000
      intent = 0
      const to = window.location.hash
      here = to
      if (!box) return
      const top = back ? (places.get(to) ?? 0) : 0
      // After the new page has drawn; once more for pages that fill in after loading.
      requestAnimationFrame(() => {
        box.scrollTop = top
      })
      if (top) setTimeout(() => window.location.hash === to && (box.scrollTop = top), 400)
    }
    const onScroll = (e: Event) => {
      if (e.target === main()) places.set(here, (e.target as HTMLElement).scrollTop)
    }
    document.addEventListener('click', onIntent, true)
    window.addEventListener(NAVIGATE_EVENT, onIntent)
    window.addEventListener('hashchange', onHash)
    document.addEventListener('scroll', onScroll, { capture: true, passive: true })
    return () => {
      document.removeEventListener('click', onIntent, true)
      window.removeEventListener(NAVIGATE_EVENT, onIntent)
      window.removeEventListener('hashchange', onHash)
      document.removeEventListener('scroll', onScroll, { capture: true })
    }
  }, [])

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

  // A stored session may have expired or been signed out elsewhere; drop it when the server says so.
  // Otherwise refresh what the server says about this person (kids mode, downloads).
  useEffect(() => {
    if (user) client.me().then(updateUser, (e: { status?: number }) => e.status === 401 && signOut())
  }, [client])

  // Reader settings and language follow the person between devices.
  useEffect(() => {
    applyEink()
    if (!user) return
    syncPrefs(client).then(
      ({ locale }) => {
        if (locale && locale !== currentLocale()) void changeLanguage(client, locale)
      },
      () => undefined
    )
    return stopSync
  }, [client, user?.id])

  useEffect(() => {
    if (user) client.podcastPreferences().then((p) => setPodcastsOn(p.enabled), () => undefined)
  }, [client, user?.id])

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPalette((p) => !p)
      } else if (e.key === '/' && !e.ctrlKey && !e.metaKey && !(e.target instanceof HTMLElement && e.target.closest('input, textarea, select, [contenteditable="true"]'))) {
        // "/" jumps to the search box, as on most sites.
        const box = document.getElementById('appbar-search')
        if (box) {
          e.preventDefault()
          box.focus()
        }
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  // The server ended this session (it expired, or was signed out from another device): show the
  // sign-in screen rather than a page of failed requests.
  useEffect(() => {
    const ended = () => {
      clearSession(client)
      setUser(null)
    }
    client.onSignedOut = ended
    window.addEventListener(SIGNED_OUT_EVENT, ended)
    return () => {
      client.onSignedOut = undefined
      window.removeEventListener(SIGNED_OUT_EVENT, ended)
    }
  }, [client])

  function signOut() {
    // Ends the session on the server too; signing out works offline all the same.
    client.logout().catch(() => undefined)
    clearSession(client)
    setUser(null)
  }

  function updateUser(next: SessionUser) {
    localStorage.setItem('biblionox.user', JSON.stringify(next))
    setUser(next)
  }

  async function leaveKidsMode() {
    const pin = window.prompt(t('kids.pinPrompt')) ?? undefined
    if (pin === undefined) return
    try {
      updateUser(await api<SessionUser>('/account/kids-mode', 'POST', { on: false, pin }))
    } catch (err) {
      window.alert((err as Error).message)
    }
  }

  const commands = useMemo<Command[]>(
    () => [
      ...NAV.filter((n) => showItem(n, user)).map((n) => ({ id: `nav:${n.id}`, label: t(n.label), group: 'pages' as const, run: () => navigate(n.id === 'home' ? href.home() : href.page(n.id)) })),
      ...THEMES.map((th) => ({ id: `theme:${th}`, label: t('palette.theme', { name: t(`theme.${th}` as StringKey) }), group: 'actions' as const, run: () => setTheme(th) })),
      { id: 'signout', label: t('login.signOut'), group: 'actions' as const, run: signOut }
    ],
    [user?.role, user?.kidsMode]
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
    <AppContext.Provider value={{ client, user, signOut, updateUser }}>
      <PlayerProvider>
        <div className={reading ? 'shell reading' : 'shell'}>
          <a className="skip" href="#main">
            {t('nav.skip')}
          </a>
          {!reading && (
            <header className="appbar">
              <span className="wordmark">{t('app.name')}</span>
              {user.kidsMode && (
                <span className="kids-badge" role="status">
                  {t('kids.banner')}
                </span>
              )}
              <form
                role="search"
                className="appbar-search"
                onSubmit={(e) => {
                  e.preventDefault()
                  const q = (new FormData(e.currentTarget).get('q') as string).trim()
                  if (q) navigate(href.search(q))
                }}
              >
                <input id="appbar-search" name="q" type="search" aria-label={t('search.label')} placeholder={t('search.short')} aria-keyshortcuts="/" key={route.name === 'search' ? route.q : 'q'} defaultValue={route.name === 'search' ? route.q : ''} />
              </form>
              <div className="appbar-tools">
                <NotificationBell />
                <button className="palette-open" onClick={() => setPalette(true)} aria-keyshortcuts="Control+K">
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
                {user.kidsMode ? (
                  <button onClick={leaveKidsMode}>{t('kids.exit')}</button>
                ) : (
                  <button onClick={signOut}>{t('login.signOut')}</button>
                )}
              </div>
            </header>
          )}
          {!reading && (
            <nav className="rail" aria-label={t('nav.main')}>
              {NAV_GROUPS.map((g) => {
                const items = g.items.filter((n) => showItem(n, user) && (n.id !== 'podcasts' || podcastsOn || current === 'podcasts'))
                if (!items.length) return null
                return (
                  <div key={g.label} className="rail-group">
                    <h2 className="rail-heading">{t(g.label)}</h2>
                    <ul>
                      {items.map((n) => (
                        <li key={n.id}>
                          <a className="navlink" href={n.id === 'home' ? href.home() : href.page(n.id)} aria-current={n.id === current ? 'page' : undefined}>
                            {t(n.label)}
                          </a>
                        </li>
                      ))}
                    </ul>
                  </div>
                )
              })}
            </nav>
          )}
          <main id="main" tabIndex={-1}>
            <ErrorBoundary resetKey={window.location.hash}>
              <Page route={route} onPodcastsChange={setPodcastsOn} />
            </ErrorBoundary>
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

function Page({ route, onPodcastsChange }: { route: Route; onPodcastsChange: (on: boolean) => void }) {
  switch (route.name) {
    case 'home':
      return <Home />
    case 'library':
      return <Library libraryId={route.id} />
    case 'work':
      return <Book id={route.id} />
    case 'read':
      return (
        <ReaderPage
          key={`${route.workId}/${route.holdingId}/${route.readAlong ? 1 : 0}/${route.find ?? ''}/${route.at ?? ''}`}
          workId={route.workId}
          holdingId={route.holdingId}
          readAlong={route.readAlong}
          find={route.find ? { words: route.find, at: route.at } : undefined}
        />
      )
    case 'search':
      return <SearchPage q={route.q} />
    case 'person':
      return <Person kind={route.kind} id={route.id} />
    case 'shelf':
      return <Shelf id={route.id} />
    case 'playlist':
      return <Playlist id={route.id} />
    case 'podcast':
      return <PodcastShowPage key={route.id} id={route.id} />
    case 'year':
      return <YearPage year={route.year} />
    case 'page': {
      const nav = NAV.find((n) => n.id === route.page)
      if (route.page === 'library') return <Library />
      if (route.page === 'shelves') return <ShelvesPage />
      if (route.page === 'playlists') return <PlaylistsPage />
      if (route.page === 'podcasts') return <PodcastsPage onEnabledChange={onPodcastsChange} />
      if (route.page === 'stats') return <StatsPage />
      if (route.page === 'series' || route.page === 'authors') return <PeopleList kind={route.page} />
      if (route.page === 'search') return <SearchPage q="" />
      const OWN: Record<string, ComponentType> = { admin: AdminPage, account: AccountPage, devices: DevicesPage, notifications: NotificationsPage, preferences: PreferencesPage, vocabulary: VocabularyPage }
      const Tool = OWN[route.page] ?? TOOL_PAGES[route.page]
      if (Tool)
        return (
          <>
            <h1>{nav ? t(nav.label) : route.page}</h1>
            <Tool />
          </>
        )
      return (
        <>
          <h1>{t('page.notFoundTitle')}</h1>
          <p>{t('page.notFound')}</p>
          <p>
            <a href={href.home()}>{t('page.goHome')}</a>
          </p>
        </>
      )
    }
  }
}
