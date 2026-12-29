import type { HomeData, HomeLayout, HomeRowData, LibrarySummary, ReadingGoal, ReadingStats } from '@biblionox/api-client'
import { Stickers } from '../family/Stickers'
import { dailyMinutes } from '../journal/MoreGoals'
import { ArrowUpRight, BookOpen, Settings2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Scene } from '../components/Scene'
import { ScrollRow } from '../components/ScrollRow'
import { libraryIcon } from '../components/Sidebar'
import { WorkCard } from '../components/WorkCard'
import { useApp } from '../context'
import { t, type StringKey } from '../i18n'
import { duration, localZone } from '../journal/format'
import { Board, type PanelDef } from '../panels/Board'
import { p } from '../panels/text'
import { href } from '../router'
import { DailyHighlight } from '../discover/DailyHighlight'
import { GoalWall, SeriesGaps, YourWeek } from '../discover/ReadingCards'
import { DiscoveryRow } from '../discover/DiscoveryRow'
import { TimeToRead } from '../discover/TimeToRead'

/** The rows in the order they come in. */
const ROWS = ['continue', 'up-next', 'time-to-read', 'week', 'goal', 'highlight', 'recent', 'deals-digital', 'free', 'want', 'more-by-authors', 'because', 'series-gaps', 'popular', 'deals-print', 'rediscover', 'quick-listens', 'favourites', 'finished', 'libraries']
const SHOP_ROWS = ['deals-digital', 'free', 'popular', 'deals-print'] as const
type ShopRow = (typeof SHOP_ROWS)[number]
const isShopRow = (id: string): id is ShopRow => (SHOP_ROWS as readonly string[]).includes(id)

/** A row's heading. */
export function rowTitle(id: string, about?: string | null): string {
  if (id.startsWith('shelf:')) return t('home.row.shelf', { name: about ?? '' })
  if (id === 'because') return about ? t('home.row.because', { title: about }) : t('home.row.becauseAny')
  return t(`home.row.${id}` as StringKey)
}

export function Home() {
  const { client, user } = useApp()
  const [data, setData] = useState<HomeData | null>(null)
  const [failed, setFailed] = useState(false)
  const [libraries, setLibraries] = useState<LibrarySummary[]>([])
  const [today, setToday] = useState<ReadingStats | null>(null)
  const [goals, setGoals] = useState<ReadingGoal[]>([])
  const [saveFailed, setSaveFailed] = useState(false)
  const [customizing, setCustomizing] = useState(false)

  // The arrangement made here, which an answer already on its way from the server must not undo.
  const arranged = useRef<HomeLayout | null>(null)
  const saving = useRef<Promise<unknown>>(Promise.resolve())

  const load = useCallback(() => {
    client.home().then(
      (d) => {
        setData(arranged.current ? { ...d, layout: arranged.current } : d)
        setFailed(false)
      },
      () => setFailed(true)
    )
  }, [client])

  useEffect(() => {
    load()
    client.readingStats({ days: 1, tz: localZone() }).then(setToday, () => setToday(null))
    client.libraries().then((r) => setLibraries(r.libraries), () => setLibraries([]))
    client.goals(localZone()).then((r) => setGoals(r.goals), () => setGoals([]))
  }, [client, load])

  const year = new Date().getFullYear()
  const bookGoal = goals.find((g) => g.metric === 'books' && g.year === year)
  const minuteGoal = dailyMinutes(goals)
  const todaySeconds = today ? today.totals.readSeconds + today.totals.listenSeconds : 0
  const isAdmin = user.role === 'admin' && !user.kidsMode
  const libraryRows = new Map((data?.rows ?? []).map((r) => [r.id, r]))
  const shelves = (data?.layout.order ?? []).filter((id) => id.startsWith('shelf:')).sort()

  const saveLayout = (layout: HomeLayout) => {
    // Shown at once; the server's answer brings the rows that were turned on.
    arranged.current = layout
    setData((d) => (d ? { ...d, layout } : d))
    // One after another, so the last change made is the last one kept.
    saving.current = saving.current
      .then(() => client.saveHomeLayout(layout))
      .then(
        () => setSaveFailed(false),
        () => setSaveFailed(true)
      )
      .then(() => arranged.current === layout && load())
  }

  const presets = useMemo(
    () => [
      { name: p('preset.reading'), layout: { order: ['continue', 'time-to-read', 'week', 'goal', 'up-next', 'quick-listens', 'libraries'], hidden: [...ROWS.filter((id) => !['continue', 'time-to-read', 'week', 'goal', 'up-next', 'quick-listens', 'libraries'].includes(id)), ...shelves], width: { 'up-next': 3 as const, 'quick-listens': 3 as const } } },
      { name: p('preset.browse'), layout: { order: ['recent', 'because', 'more-by-authors', 'rediscover', 'popular', 'free', 'deals-digital', 'want'], hidden: ['continue', 'up-next', 'time-to-read', 'week', 'goal', 'highlight', 'finished', 'deals-print', ...shelves] } }
    ],
    [shelves.join()]
  )
  const content = (id: string) => {
    if (id === 'libraries') return libraries.length > 1 ? <LibraryTiles libraries={libraries} /> : null
    if (isShopRow(id)) {
      if (!data?.discovery.enabled) return null
      const sources = data.discovery.sources[id] ?? 0
      // Only admins can turn sources on, so only they see an empty row with a hint.
      if (!sources && !isAdmin) return null
      return <DiscoveryRow shelf={id} title={rowTitle(id)} hasSources={sources > 0} isAdmin={isAdmin} />
    }
    const row = libraryRows.get(id)
    if (id === 'highlight') return row ? <DailyHighlight title={rowTitle(id)} /> : null
    if (id === 'time-to-read') return row ? <TimeToRead title={rowTitle(id)} /> : null
    if (id === 'week') return row ? <YourWeek title={rowTitle(id)} /> : null
    if (id === 'goal') return row ? <GoalWall title={rowTitle(id)} /> : null
    if (id === 'series-gaps') return row ? <SeriesGaps title={rowTitle(id)} /> : null
    return row ? <WorkRow row={row} /> : null
  }
  // A row's usual place is the app's own order, then the person's shelves, which start out hidden.
  const panels: PanelDef[] = data
    ? [...ROWS, ...shelves].filter((id) => data.layout.order.includes(id)).map((id) => ({ id, title: rowTitle(id, id.startsWith('shelf:') ? data.shelfNames[id] : libraryRows.get(id)?.about), content: content(id), hidden: id.startsWith('shelf:') }))
    : []
  const latest = libraryRows.get('continue')?.works[0]
  const nothingYet = data && data.rows.length === 0

  return (
    <>
      <header className="masthead">
        <Scene />
        <div className="masthead-copy">
          <h1>{t('home.title')}</h1>
          <p>{t('home.greeting', { name: user.username })}</p>
          {today && (todaySeconds > 0 || today.streak.current > 0 || goals.length > 0) && (
            <p className="home-today">
              <a href={href.page('stats')}>
                {minuteGoal
                  ? t('stats.minutesGoalProgress', { n: String(minuteGoal.progress), target: String(minuteGoal.target) })
                  : t('home.today', { time: duration(todaySeconds) })}
              </a>
              {today.streak.current > 1 && <span> · {t('home.streak', { n: String(today.streak.current) })}</span>}
              {bookGoal && <span> · {t('stats.booksGoalProgress', { n: String(bookGoal.progress), target: String(bookGoal.target), year: String(year) })}</span>}
            </p>
          )}
          <div className="actions">
            {latest && (
              <a className="button primary with-icon" href={href.work(latest.id)}>
                <BookOpen size={16} aria-hidden="true" /> <span className="masthead-title">{t('home.continueWith', { title: latest.title })}</span>
              </a>
            )}
            {data && user.role !== 'guest' && (
              <button type="button" className="with-icon" aria-expanded={customizing} onClick={() => setCustomizing((c) => !c)}>
                <Settings2 size={16} aria-hidden="true" /> {t('home.customize')}
              </button>
            )}
          </div>
        </div>
      </header>
      {saveFailed && (
        <p className="error" role="alert">
          {p('notSaved')}
        </p>
      )}
      {failed && <p role="alert">{t('home.loadFailed')}</p>}
      <Stickers />
      {data && <Board screen="home" panels={panels} presets={presets} arranging={customizing} onArrange={setCustomizing} shared={{ order: data.layout.order, hidden: data.layout.hidden, save: (order, hidden) => saveLayout({ order, hidden }) }} />}
      {nothingYet && libraries.length === 0 && <p>{t('home.empty')}</p>}
    </>
  )
}

function WorkRow({ row }: { row: HomeRowData }) {
  const headingId = `h-${row.id.replace(/[^a-z0-9-]/gi, '-')}`
  const seeAll = row.link?.shelfId ? href.shelf(row.link.shelfId) : row.id === 'recent' ? href.page('library') : null
  return (
    <section aria-labelledby={headingId} className="home-row">
      <div className="row-head">
        <h2 id={headingId}>{rowTitle(row.id, row.about)}</h2>
        {seeAll && (
          <a href={seeAll} className="see-all">
            {t('home.seeAll')}
          </a>
        )}
      </div>
      <ScrollRow>
        {row.works.map((w) => (
          <WorkCard key={w.id} work={w} />
        ))}
      </ScrollRow>
    </section>
  )
}

function LibraryTiles({ libraries }: { libraries: LibrarySummary[] }) {
  return (
    <section aria-labelledby="h-libraries" className="home-row">
      <h2 id="h-libraries">{t('home.libraries')}</h2>
      <ul className="library-tiles">
        {libraries.map((l) => {
          const Icon = libraryIcon(l.type)
          return (
            <li key={l.id}>
              <a href={href.library(l.id)}>
                <Icon size={22} aria-hidden="true" />
                <span>{l.name}</span>
                <ArrowUpRight className="tile-go" size={17} aria-hidden="true" />
              </a>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
