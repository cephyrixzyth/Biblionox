import type { About, BiblionoxClient, LibrarySummary, SessionUser } from '@biblionox/api-client'
import { color, type Theme } from '@biblionox/ui'
import { useEffect, useMemo, useState, type ComponentType } from 'react'
import { AppearancePage } from './appearance/AppearancePage'
import { applyAppearance, useAppearance } from './appearance/store'
import { AccountMenu } from './components/AccountMenu'
import { askSecret, tell } from './components/ask'
import { Breadcrumb } from './components/Breadcrumb'
import { CommandPalette, type Command } from './components/CommandPalette'
import { ALL_ITEMS, saveLook, Sidebar, showItem, storedLook, storedOpenLook, type MenuLook } from './components/Sidebar'
import { ThemeMenu } from './components/ThemeMenu'
import { ErrorBoundary } from './components/ErrorBoundary'
import { AppContext } from './context'
import { currentLocale, t, type StringKey } from './i18n'
import { applyEink, stopSync, syncPrefs } from './lib/prefs'
import { forgetLayouts, panelCommands } from './panels/store'
import { PlayerPage } from './player/PlayerPage'
import { JoinTogether } from './player/Together'
import { flushQueue } from './lib/progress'
import { Book } from './pages/Book'
import { Home } from './pages/Home'
import { Library } from './pages/Library'
import { Login } from './pages/Login'
import { ConnectAssistant } from './account/ConnectAssistant'
import { MiniPlayer, PlayerProvider } from './player/Player'
import { ReaderPage } from './readers/ReaderPage'
import { SideBySide } from './readers/SideBySide'
import { SittingNote } from './journal/SittingNote'
import { LimitGate } from './family/LimitGate'
import { AccountPage } from './account/AccountPage'
import { AddBooksPage } from './tools/AddBooks'
import { LinkPage } from './account/LinkPage'
import { SharedPage } from './share/SharedPage'
import { AdminPage } from './admin/AdminPage'
import { api, SIGNED_OUT_EVENT } from './tools/api'
import { DevicesPage } from './devices/DevicesPage'
import { changeLanguage, PreferencesPage } from './prefs/PreferencesPage'
import { BorrowedPage } from './library/BorrowedPage'
import { StartPage } from './library/StartLink'
import { VocabularyPage } from './vocab/VocabularyPage'
import { Person, PeopleList } from './pages/People'
import { Shelf, ShelvesPage } from './shelves/Shelves'
import { Playlist, PlaylistsPage } from './playlists/Playlists'
import { PodcastShowPage, PodcastsPage } from './podcasts/Podcasts'
import { ChallengesPage } from './journal/ChallengesPage'
import { MonthPage } from './journal/MonthPage'
import { OwnListsPage } from './journal/OwnListsPage'
import { StatsPage, YearPage } from './journal/StatsPage'
import { AchievementsPage } from './social/Achievements'
import { CommunityPage } from './social/Community'
import { NotificationBell, NotificationsPage } from './notify/Notifications'
import { SearchPage } from './search/SearchPage'
import { TOOL_PAGES } from './tools'
import { href, navigate, NAVIGATE_EVENT, REPLACE_EVENT, useRoute, type Route } from './router'
import { clearSession, createClient, saveSession, storedUser } from './session'
import { applyLook, initialLook, LOOKS, saveLook as saveAppLook, type Look } from './looks/looks'
import { useThemeNow } from './appearance/themeHours'
import { lastBookLink } from './lib/lastBook'
import { applyTheme, initialTheme, THEMES } from './theme'
import { Menu, PanelLeft } from 'lucide-react'
import { ClassesPage } from './library/ClassesPage'
import { offerTour, useTourStep } from './tour/state'
import { partsFor } from './tour/steps'
import { w } from './tour/strings'
import { TourHost, useTourMenu } from './tour/Tour'

export function App({ client: given }: { client?: BiblionoxClient }) {
  const client = useMemo(() => given ?? createClient(), [given])
  const [theme, setTheme] = useState<Theme>(initialTheme)
  const shownTheme = useThemeNow(theme)
  // How the app is built up, above its colours. (`look` below is only how wide the menu is.)
  const [appLook, setAppLook] = useState<Look>(initialLook)
  const [user, setUser] = useState<SessionUser | null>(storedUser)
  const [about, setAbout] = useState<About | null>(null)
  const [online, setOnline] = useState<boolean | null>(null)
  const [palette, setPalette] = useState(false)
  // Each person can hide podcasts from their menu.
  const [podcastsOn, setPodcastsOn] = useState(true)
  const [libraries, setLibraries] = useState<LibrarySummary[]>([])
  // On phones the full menu opens as a sheet over the page.
  const [menuOpen, setMenuOpen] = useState(false)
  // On wide screens the menu can shrink to icons or go away.
  const appearance = useAppearance()
  const [look, setLook] = useState<MenuLook>(storedLook)
  useEffect(() => saveLook(look), [look])
  const toggleMenu = () => setLook((l) => (l === 'hidden' ? storedOpenLook() : 'hidden'))
  // Which walkthrough parts the server says this person has seen; unknown until it answers.
  const [tourSeen, setTourSeen] = useState<{ userId: string; seen: Record<string, number> | null | undefined } | null>(null)
  // The walkthrough opens the phone menu while it points at something in it.
  const tourMenu = useTourMenu()
  const touring = !!useTourStep()
  const route = useRoute()
  // Opened without an address of its own, the app can go straight to the last book.
  useEffect(() => {
    const last = user && /^#?\/?$/.test(window.location.hash) ? lastBookLink(user.id) : null
    if (last) navigate(last)
  }, [])

  useEffect(() => setMenuOpen(false), [JSON.stringify(route)])

  // Pages scroll inside <main>. A new page starts at the top; going back returns to where it was.
  useEffect(() => {
    const places = new Map<string, number>()
    let here = window.location.hash
    // A click or a navigate() just before the address changes means a new page; an address that
    // changes by itself is Back or Forward.
    let intent = 0
    let settling = 0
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
      // After the new page has drawn; again when a page that fills in after loading is long enough.
      requestAnimationFrame(() => {
        box.scrollTop = top
      })
      clearInterval(settling)
      if (!top) return
      const until = Date.now() + 4000
      settling = window.setInterval(() => {
        // Stops once the page is long enough to hold the place, or the reader has gone elsewhere.
        if (window.location.hash !== to || Date.now() > until) return clearInterval(settling)
        if (box.scrollHeight - box.clientHeight < top) return
        box.scrollTop = top
        clearInterval(settling)
      }, 100)
    }
    const onScroll = (e: Event) => {
      if (e.target === main()) places.set(here, (e.target as HTMLElement).scrollTop)
    }
    const onReplace = () => {
      here = window.location.hash
    }
    window.addEventListener(REPLACE_EVENT, onReplace)
    document.addEventListener('click', onIntent, true)
    window.addEventListener(NAVIGATE_EVENT, onIntent)
    window.addEventListener('hashchange', onHash)
    document.addEventListener('scroll', onScroll, { capture: true, passive: true })
    return () => {
      window.removeEventListener(REPLACE_EVENT, onReplace)
      clearInterval(settling)
      document.removeEventListener('click', onIntent, true)
      window.removeEventListener(NAVIGATE_EVENT, onIntent)
      window.removeEventListener('hashchange', onHash)
      document.removeEventListener('scroll', onScroll, { capture: true })
    }
  }, [])

  useEffect(() => {
    applyTheme(shownTheme)
    applyAppearance(appearance, shownTheme)
    localStorage.setItem('theme', theme)
    // For public/first-paint.js, the next time the app opens.
    localStorage.setItem('theme.ground', color[shownTheme].bg)
  }, [theme, shownTheme, appearance])

  useEffect(() => {
    applyLook(appLook)
    saveAppLook(appLook)
  }, [appLook])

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
    const userId = user.id
    syncPrefs(client).then(
      ({ locale, tour }) => {
        setTourSeen({ userId, seen: tour })
        if (locale && locale !== currentLocale()) void changeLanguage(client, locale)
        // The language came from the browser: tell the server too, which writes the notifications.
        else if (!locale && currentLocale() !== 'en') void client.savePreferences({ locale: currentLocale() }).catch(() => undefined)
      },
      () => undefined
    )
    return stopSync
  }, [client, user?.id])

  useEffect(() => {
    if (user) client.libraries().then((r) => setLibraries(r.libraries), () => setLibraries([]))
  }, [client, user?.id])

  useEffect(() => {
    if (user) client.podcastPreferences().then((p) => setPodcastsOn(p.enabled), () => undefined)
  }, [client, user?.id])

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPalette((p) => !p)
      } else if (e.code === 'Backslash' && (e.ctrlKey || e.metaKey) && !e.altKey) {
        e.preventDefault()
        if (e.shiftKey) toggleMenu()
        else setLook((l) => (l === 'full' ? 'icons' : 'full'))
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
    forgetLayouts()
    setUser(null)
  }

  function updateUser(next: SessionUser) {
    localStorage.setItem('biblionox.user', JSON.stringify(next))
    setUser(next)
  }

  async function leaveKidsMode() {
    const pin = await askSecret(t('kids.pinPrompt'), t('kids.exit'), { inputMode: 'numeric', optional: true })
    if (pin === null) return
    try {
      updateUser(await api<SessionUser>('/account/kids-mode', 'POST', { on: false, pin }))
    } catch (err) {
      await tell((err as Error).message)
    }
  }

  const commands = useMemo<Command[]>(
    () => [
      ...ALL_ITEMS.filter((n) => showItem(n, user)).map((n) => ({ id: `nav:${n.id}`, label: t(n.label), group: 'pages' as const, run: () => navigate(n.id === 'home' ? href.home() : n.id === 'search' ? href.search() : href.page(n.id)) })),
      ...libraries.map((l) => ({ id: `library:${l.id}`, label: l.name, group: 'pages' as const, run: () => navigate(href.library(l.id)) })),
      ...THEMES.map((th) => ({ id: `theme:${th}`, label: t('palette.theme', { name: t(`theme.${th}` as StringKey) }), group: 'actions' as const, run: () => setTheme(th) })),
      ...LOOKS.map((l) => ({ id: `look:${l}`, label: t('palette.look', { name: t(`look.${l}` as StringKey) }), group: 'actions' as const, run: () => setAppLook(l) })),
      ...(user && !user.kidsMode ? [{ id: 'tour', label: w('menu.start'), group: 'actions' as const, run: () => offerTour(partsFor(user.role)) }] : []),
      { id: 'signout', label: t('login.signOut'), group: 'actions' as const, run: signOut }
    ],
    [user?.role, user?.kidsMode, libraries]
  )

  const signIn = (token: string, u: SessionUser) => {
    saveSession(client, token, u)
    setUser(u)
  }

  // Opened from a mail or a message, by someone who may be signed in here or not.
  if (route.name === 'link') return <LinkPage key={route.code} client={client} kind={route.kind} code={route.code} onSignedIn={signIn} />

  // What a share link shows, to anyone, signed in or not.
  if (route.name === 'shared') return <SharedPage key={route.token} token={route.token} />

  if (!user) {
    return (
      <Login
        client={client}
        onSignedIn={signIn}
      />
    )
  }

  const reading = route.name === 'read' || route.name === 'side'
  // The walkthrough needs the menu's names while it runs.
  const shownLook = touring ? 'full' : look

  return (
    <AppContext.Provider value={{ client, user, signOut, updateUser }}>
      <PlayerProvider>
        <div className={reading ? 'shell reading' : `shell menu-${shownLook}`}>
          <a className="skip" href="#main">
            {t('nav.skip')}
          </a>
          {!reading && (
            <header className="appbar">
              <button type="button" className="icon-button menu-open" aria-label={t('nav.more')} aria-expanded={menuOpen} onClick={() => setMenuOpen((o) => !o)}>
                <Menu size={20} aria-hidden="true" />
              </button>
              <button type="button" className="icon-button menu-hide" aria-label={t(look === 'hidden' ? 'menu.show' : 'menu.hide')} title={`${t(look === 'hidden' ? 'menu.show' : 'menu.hide')} (Ctrl+Shift+\\)`} aria-expanded={look !== 'hidden'} onClick={toggleMenu}>
                <PanelLeft size={18} aria-hidden="true" />
              </button>
              <span className="wordmark appbar-mark">{t('app.name')}</span>
              <Breadcrumb route={route} libraries={libraries} />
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
                <kbd className="search-hint" aria-hidden="true">
                  /
                </kbd>
              </form>
              <div className="appbar-tools">
                <button className="palette-open" onClick={() => setPalette(true)} aria-keyshortcuts="Control+K">
                  <span className="sr">{t('nav.palette')}</span>
                  <kbd aria-hidden="true">Ctrl K</kbd>
                </button>
                <ThemeMenu theme={theme} onTheme={setTheme} look={appLook} onLook={setAppLook} />
                <NotificationBell />
                {user.kidsMode ? (
                  <button onClick={leaveKidsMode}>{t('kids.exit')}</button>
                ) : (
                  <AccountMenu user={user} onSignOut={signOut} />
                )}
              </div>
            </header>
          )}
          {!reading && (
            <Sidebar
              user={user}
              route={route}
              libraries={libraries}
              hidden={new Set(podcastsOn ? [] : ['podcasts'])}
              open={menuOpen || tourMenu}
              onOpen={() => setMenuOpen(true)}
              onClose={() => setMenuOpen(false)}
              look={shownLook}
              onLook={setLook}
            >
              <footer className={online === false ? 'status offline' : 'status'} role="status">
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
            </Sidebar>
          )}
          {!reading && menuOpen && <div className="rail-scrim" onClick={() => setMenuOpen(false)} aria-hidden="true" />}
          <main id="main" tabIndex={-1}>
            <ErrorBoundary resetKey={window.location.hash}>
              {route.name === 'page' && route.page === 'appearance' ? <AppearancePage theme={theme} onTheme={setTheme} look={appLook} onLook={setAppLook} menu={look} onMenu={setLook} /> : <Page route={route} onPodcastsChange={setPodcastsOn} />}
            </ErrorBoundary>
          </main>
          <LimitGate reading={route.name === 'read'} />
          <SittingNote route={route} />
          <MiniPlayer away={route.name === 'page' && route.page === 'player'} />
        </div>
        <CommandPalette commands={palette ? [...panelCommands().map((c) => ({ ...c, group: 'actions' as const })), ...commands] : commands} open={palette} onClose={() => setPalette(false)} />
        <TourHost client={client} user={user} seen={tourSeen?.userId === user.id ? tourSeen.seen : undefined} route={route} />
      </PlayerProvider>
    </AppContext.Provider>
  )
}

function Page({ route, onPodcastsChange }: { route: Route; onPodcastsChange: (on: boolean) => void }) {
  switch (route.name) {
    case 'home':
      return <Home />
    case 'library':
      return <Library libraryId={route.id} route={route} />
    case 'work':
      return <Book id={route.id} />
    case 'read':
      return (
        <ReaderPage
          key={`${route.workId}/${route.holdingId}/${route.readAlong ? 1 : 0}/${route.find ?? ''}/${route.at ?? ''}/${route.mark ?? ''}/${route.markId ?? ''}/${route.list ?? ''}/${route.setlist ?? ''}/${route.end ? 1 : 0}/${route.on ? 1 : 0}`}
          workId={route.workId}
          holdingId={route.holdingId}
          readAlong={route.readAlong}
          list={route.list}
          setlist={route.setlist}
          end={route.end}
          on={route.on}
          find={route.find ? { words: route.find, at: route.at } : undefined}
          mark={route.mark ? { locator: route.mark, id: route.markId } : undefined}
        />
      )
    case 'together':
      return <JoinTogether key={route.code} code={route.code} />
    case 'start':
      return <StartPage key={`${route.workId}/${route.holdingId}`} workId={route.workId} holdingId={route.holdingId} />
    case 'side':
      return <SideBySide first={route.first} second={route.second} />
    case 'search':
      return <SearchPage q={route.q} />
    case 'person':
      return <Person kind={route.kind} id={route.id} />
    case 'shelf':
      return <Shelf key={route.id} id={route.id} />
    case 'playlist':
      return <Playlist key={route.id} id={route.id} />
    case 'podcast':
      return <PodcastShowPage key={route.id} id={route.id} />
    case 'year':
      return <YearPage year={route.year} />
    case 'month':
      return <MonthPage key={route.month} month={route.month} />
    case 'connect':
      return <ConnectAssistant key={route.ticket} ticket={route.ticket} />
    case 'session':
      return (
        <>
          <h1>{t('nav.account')}</h1>
          <AccountPage session={route.id} />
        </>
      )
    case 'page': {
      const nav = ALL_ITEMS.find((n) => n.id === route.page)
      if (route.page === 'library') return <Library />
      if (route.page === 'shelves') return <ShelvesPage />
      if (route.page === 'playlists') return <PlaylistsPage />
      if (route.page === 'podcasts') return <PodcastsPage onEnabledChange={onPodcastsChange} />
      if (route.page === 'stats') return <StatsPage />
      if (route.page === 'own-lists') return <OwnListsPage />
      if (route.page === 'series' || route.page === 'authors') return <PeopleList kind={route.page} />
      if (route.page === 'classes') return <ClassesPage />
      if (route.page === 'search') return <SearchPage q="" />
      if (route.page === 'player') return <PlayerPage />
      if (route.page === 'add-books') return <AddBooksPage />
      const OWN: Record<string, ComponentType> = { admin: AdminPage, account: AccountPage, community: CommunityPage, achievements: AchievementsPage, challenges: ChallengesPage, devices: DevicesPage, notifications: NotificationsPage, preferences: PreferencesPage, vocabulary: VocabularyPage, borrowed: BorrowedPage }
      // Reached from the highlights page, so it has no menu entry and writes its own heading.
      if (route.page === 'topics') return <TOOL_PAGES.topics />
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
