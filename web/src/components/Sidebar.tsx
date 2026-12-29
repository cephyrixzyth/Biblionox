import type { LibrarySummary, SessionUser } from '@biblionox/api-client'
import {
  BarChart3,
  BookMarked,
  CalendarClock,
  BookOpen,
  BookOpenText,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CloudDownload,
  Compass,
  Download,
  Gauge,
  GitBranch,
  Globe,
  Headphones,
  Highlighter,
  House,
  Inbox,
  Languages,
  Layers,
  LibraryBig,
  ListChecks,
  ListMusic,
  ListTodo,
  Menu,
  Mic,
  Newspaper,
  Plug,
  Search,
  ShieldCheck,
  ShoppingBag,
  SlidersHorizontal,
  Bell,
  Star,
  Tablets,
  UserRound,
  Users,
  Library as LibraryIcon,
  CopyMinus,
  Baby,
  HardDrive,
  HeartPulse,
  History,
  Stethoscope,
  Package,
  Palette,
  FileCog,
  Flame,
  Trophy,
  HeartHandshake,
  type LucideIcon
} from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { t, type StringKey } from '../i18n'
import { href, type Route } from '../router'
import { useTourStep } from '../tour/state'

export type NavItem = { id: string; label: StringKey; icon: LucideIcon; adminOnly?: boolean; inKidsMode?: boolean }
export type NavGroup = { id: string; label: StringKey; items: NavItem[]; /** Shut until opened, unless the page shown is in it. */ closed?: boolean }

/**
 * The menu. Reading comes first and stays short; getting books, comics sources and settings are
 * folded away until wanted, so the list fits on one screen.
 */
export const NAV_GROUPS: NavGroup[] = [
  {
    id: 'browse',
    label: 'navgroup.browse',
    items: [
      { id: 'series', label: 'nav.series', icon: Layers, inKidsMode: true },
      { id: 'authors', label: 'nav.authors', icon: Users, inKidsMode: true },
      { id: 'shelves', label: 'nav.shelves', icon: BookMarked, inKidsMode: true },
      { id: 'playlists', label: 'nav.playlists', icon: ListMusic },
      { id: 'podcasts', label: 'nav.podcasts', icon: Mic },
      { id: 'physical', label: 'nav.physical', icon: Package }
    ]
  },
  {
    id: 'you',
    label: 'navgroup.you',
    items: [
      { id: 'stats', label: 'nav.stats', icon: BarChart3 },
      { id: 'achievements', label: 'nav.achievements', icon: Trophy, inKidsMode: true },
      { id: 'challenges', label: 'nav.challenges', icon: ListChecks, inKidsMode: true },
      { id: 'community', label: 'nav.community', icon: HeartHandshake },
      { id: 'annotations', label: 'nav.annotations', icon: Highlighter },
      { id: 'vocabulary', label: 'nav.vocabulary', icon: Languages },
      { id: 'borrowed', label: 'nav.borrowed', icon: CalendarClock }
    ]
  },
  {
    id: 'get',
    label: 'navgroup.get',
    closed: true,
    items: [
      { id: 'wanted', label: 'nav.wanted', icon: Star },
      { id: 'requests', label: 'nav.requests', icon: ListTodo },
      { id: 'downloads', label: 'nav.downloads', icon: Download },
      { id: 'stores', label: 'nav.stores', icon: ShoppingBag },
      { id: 'catalogues', label: 'nav.catalogues', icon: LibraryBig },
      { id: 'from-web', label: 'nav.fromWeb', icon: Globe }
    ]
  },
  {
    id: 'comics',
    label: 'navgroup.comics',
    closed: true,
    items: [
      { id: 'browse', label: 'nav.browse', icon: Compass },
      { id: 'following', label: 'nav.following', icon: Bell },
      { id: 'pull-list', label: 'nav.pullList', icon: CloudDownload },
      { id: 'arcs', label: 'nav.arcs', icon: GitBranch }
    ]
  },
  {
    // Tidying the library: admins only, so the group doesn't show for anyone else.
    id: 'manage',
    label: 'navgroup.manage',
    items: [
      { id: 'inbox', label: 'nav.inbox', icon: Inbox, adminOnly: true },
      { id: 'duplicates', label: 'nav.duplicates', icon: CopyMinus, adminOnly: true },
      { id: 'health', label: 'nav.health', icon: HeartPulse, adminOnly: true },
      { id: 'family', label: 'nav.family', icon: Baby, adminOnly: true },
      { id: 'file-tools', label: 'nav.fileTools', icon: FileCog, adminOnly: true },
      { id: 'storage', label: 'nav.storage', icon: HardDrive, adminOnly: true },
      { id: 'activity', label: 'nav.activity', icon: History, adminOnly: true },
      { id: 'doctor', label: 'nav.doctor', icon: Stethoscope, adminOnly: true }
    ]
  },
  {
    id: 'settings',
    label: 'navgroup.settings',
    closed: true,
    items: [
      { id: 'appearance', label: 'nav.appearance', icon: Palette },
      { id: 'preferences', label: 'nav.preferences', icon: SlidersHorizontal },
      { id: 'account', label: 'nav.account', icon: UserRound },
      { id: 'devices', label: 'nav.devices', icon: Tablets },
      { id: 'notifications', label: 'nav.notifications', icon: Bell },
      { id: 'trackers', label: 'nav.trackers', icon: Plug },
      { id: 'admin', label: 'nav.admin', icon: ShieldCheck, adminOnly: true },
      { id: 'noctiflux', label: 'nav.noctiflux', icon: Flame, adminOnly: true },
      { id: 'sources', label: 'nav.sources', icon: Gauge, adminOnly: true }
    ]
  }
]

/** Pages at the top of the menu, above the libraries. */
export const TOP_ITEMS: NavItem[] = [
  { id: 'home', label: 'nav.home', icon: House, inKidsMode: true },
  { id: 'search', label: 'nav.search', icon: Search, inKidsMode: true },
  { id: 'library', label: 'nav.library', icon: LibraryBig, inKidsMode: true }
]

export const ALL_ITEMS: NavItem[] = [...TOP_ITEMS, ...NAV_GROUPS.flatMap((g) => g.items)]

/** Whether a menu item shows for this person. Kids mode keeps only the reading pages. */
export const showItem = (n: NavItem, user: SessionUser | null) => (!n.adminOnly || user?.role === 'admin') && (!user?.kidsMode || !!n.inKidsMode)

const LIBRARY_ICONS: Record<string, LucideIcon> = {
  books: BookOpen,
  audiobooks: Headphones,
  comics: BookOpenText,
  manga: BookOpenText,
  periodicals: Newspaper,
  podcasts: Mic,
  physical: Package
}
export const libraryIcon = (type: string): LucideIcon => LIBRARY_ICONS[type] ?? LibraryIcon

/** Which menu entry a page belongs to. A library's own page is "library:<id>". */
export function navId(route: Route): string {
  switch (route.name) {
    case 'page':
      return route.page
    case 'library':
      return route.id ? `library:${route.id}` : 'library'
    case 'work':
    case 'read':
      return 'library'
    case 'person':
      return route.kind
    case 'shelf':
      return 'shelves'
    case 'playlist':
      return 'playlists'
    case 'podcast':
      return 'podcasts'
    case 'year':
    case 'month':
      return 'stats'
    default:
      return route.name
  }
}

const OPEN_KEY = 'biblionox.menu.open'
function storedOpen(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(OPEN_KEY) ?? '{}') as Record<string, boolean>
  } catch {
    return {}
  }
}

/** How the menu shows on a wide screen: in full, as icons, or not at all. */
export type MenuLook = 'full' | 'icons' | 'hidden'
const LOOK_KEY = 'biblionox.menu.look'
export function storedLook(): MenuLook {
  const look = localStorage.getItem(LOOK_KEY)
  return look === 'icons' || look === 'hidden' ? look : 'full'
}
/** The look the menu comes back with after it was hidden. */
export const storedOpenLook = (): MenuLook => (localStorage.getItem(LOOK_KEY + '.open') === 'icons' ? 'icons' : 'full')
export function saveLook(look: MenuLook): void {
  localStorage.setItem(LOOK_KEY, look)
  if (look !== 'hidden') localStorage.setItem(LOOK_KEY + '.open', look)
}

export const linkFor = (id: string) => (id === 'home' ? href.home() : id === 'search' ? href.search() : href.page(id))

function Item({ id, label, icon: Icon, current, tip, onPick }: { id: string; label: string; icon: LucideIcon; current: boolean; /** Name it in a tooltip, where only the icon shows. */ tip?: boolean; onPick?: () => void }) {
  return (
    <li>
      <a className="navlink" href={id.startsWith('library:') ? href.library(id.slice(8)) : linkFor(id)} aria-current={current ? 'page' : undefined} onClick={onPick} title={tip ? label : undefined}>
        <Icon className="navicon" aria-hidden="true" size={18} strokeWidth={1.8} />
        <span className="navlabel">{label}</span>
      </a>
    </li>
  )
}

export function Sidebar({
  user,
  route,
  libraries,
  hidden,
  open,
  look,
  onLook,
  onOpen,
  onClose,
  children
}: {
  user: SessionUser
  route: Route
  libraries: LibrarySummary[]
  /** Menu entries this person turned off, such as podcasts. */
  hidden: Set<string>
  /** On phones and tablets the full menu is a sheet over the page. */
  open: boolean
  look: MenuLook
  onLook: (look: MenuLook) => void
  onOpen: () => void
  onClose: () => void
  /** The foot of the menu. */
  children?: ReactNode
}) {
  const current = navId(route)
  const icons = look === 'icons' && !open
  // The walkthrough opens the section it is talking about.
  const tourGroup = useTourStep()?.group
  const [expanded, setExpanded] = useState<Record<string, boolean>>(storedOpen)
  useEffect(() => localStorage.setItem(OPEN_KEY, JSON.stringify(expanded)), [expanded])

  // The page you're on stays in sight in a menu longer than the screen.
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const box = list.current
    const item = box?.querySelector('[aria-current="page"]')
    if (!box || !item) return
    const [b, i] = [box.getBoundingClientRect(), item.getBoundingClientRect()]
    if (i.top < b.top) box.scrollTop -= b.top - i.top + 12
    else if (i.bottom > b.bottom - 12) box.scrollTop += i.bottom - b.bottom + 12
  }, [current, libraries.length])

  const visible = (n: NavItem) => showItem(n, user) && (!hidden.has(n.id) || current === n.id)
  const groups = NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter(visible) })).filter((g) => g.items.length)
  // The libraries themselves, under "Library", so each kind of book is one click away.
  const showLibraries = libraries.length > 1 && !user.kidsMode

  return (
    <nav className={open ? 'rail open' : 'rail'} aria-label={t('nav.main')}>
      <div className="rail-full" ref={list}>
        <a className="brand" href={href.home()} onClick={onClose}>
          <img className="brand-mark" src={`${import.meta.env.BASE_URL}icon.svg`} alt="" width={30} height={30} />
          <span className="wordmark">{t('app.name')}</span>
        </a>
        <ul className="rail-list">
          {TOP_ITEMS.filter(visible).map((n) => (
            <Item key={n.id} id={n.id} label={t(n.label)} icon={n.icon} current={current === n.id} tip={icons} onPick={onClose} />
          ))}
          {showLibraries && (
            <li>
              <ul className="rail-sub" aria-label={t('nav.libraries')}>
                {libraries.map((l) => (
                  <Item key={l.id} id={`library:${l.id}`} label={l.name} icon={libraryIcon(l.type)} current={current === `library:${l.id}`} tip={icons} onPick={onClose} />
                ))}
              </ul>
            </li>
          )}
        </ul>
        {groups.map((g) => {
          const holdsCurrent = g.items.some((n) => n.id === current)
          // With icons only there are no headings to open a section by, so every section shows.
          const isOpen = icons || holdsCurrent || tourGroup === g.id || (expanded[g.id] ?? !g.closed)
          return (
            <div key={g.id} className="rail-group" data-tour={`group-${g.id}`}>
              <h2 className="rail-heading">
                <button type="button" aria-expanded={isOpen} aria-controls={`rail-${g.id}`} onClick={() => setExpanded((e) => ({ ...e, [g.id]: !isOpen }))} disabled={holdsCurrent}>
                  <ChevronDown className="chev" aria-hidden="true" size={13} />
                  <span>{t(g.label)}</span>
                </button>
              </h2>
              {isOpen && (
                <ul id={`rail-${g.id}`} className="rail-list">
                  {g.items.map((n) => (
                    <Item key={n.id} id={n.id} label={t(n.label)} icon={n.icon} current={current === n.id} tip={icons} onPick={onClose} />
                  ))}
                </ul>
              )}
            </div>
          )
        })}
      </div>
      {children}
      <button type="button" className="rail-edge" aria-label={t(icons ? 'menu.widen' : 'menu.shrink')} title={`${t(icons ? 'menu.widen' : 'menu.shrink')} (Ctrl+\\)`} onClick={() => onLook(icons ? 'full' : 'icons')}>
        {icons ? <ChevronRight size={14} aria-hidden="true" /> : <ChevronLeft size={14} aria-hidden="true" />}
      </button>
      {/* Phones and tablets: the pages used most, and a button for the rest. */}
      <ul className="tabbar">
        {TOP_ITEMS.filter(visible).map((n) => (
          <Item key={n.id} id={n.id} label={t(n.label)} icon={n.icon} current={current === n.id && !open} />
        ))}
        {visible(NAV_GROUPS[0].items[2]) && <Item id="shelves" label={t('nav.shelves')} icon={BookMarked} current={current === 'shelves' && !open} />}
        <li>
          <button type="button" className="navlink" aria-expanded={open} onClick={open ? onClose : onOpen}>
            <Menu className="navicon" aria-hidden="true" size={18} strokeWidth={1.8} />
            <span className="navlabel">{t('nav.more')}</span>
          </button>
        </li>
      </ul>
    </nav>
  )
}
