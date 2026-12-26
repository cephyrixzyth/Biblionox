import type { HomeData, HomeLayout, HomeRowData, LibrarySummary, ReadingGoal, ReadingStats } from '@biblionox/api-client'
import { ArrowUpRight, BookOpen, Settings2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Scene } from '../components/Scene'
import { ScrollRow } from '../components/ScrollRow'
import { libraryIcon } from '../components/Sidebar'
import { WorkCard } from '../components/WorkCard'
import { useApp } from '../context'
import { t, type StringKey } from '../i18n'
import { duration, localZone } from '../journal/format'
import { href } from '../router'
import { CustomizeHome } from '../discover/CustomizeHome'
import { DailyHighlight } from '../discover/DailyHighlight'
import { DiscoveryRow } from '../discover/DiscoveryRow'
import { TimeToRead } from '../discover/TimeToRead'

const SHOP_ROWS = ['deals-digital', 'free', 'deals-print'] as const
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
  const [customizing, setCustomizing] = useState(false)

  const load = useCallback(() => {
    client.home().then(
      (d) => {
        setData(d)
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
  const minuteGoal = goals.find((g) => g.metric === 'minutes')
  const todaySeconds = today ? today.totals.readSeconds + today.totals.listenSeconds : 0
  const isAdmin = user.role === 'admin' && !user.kidsMode
  const libraryRows = new Map((data?.rows ?? []).map((r) => [r.id, r]))
  const hidden = new Set(data?.layout.hidden ?? [])

  const saveLayout = async (layout: HomeLayout) => {
    const saved = await client.saveHomeLayout(layout)
    setData((d) => (d ? { ...d, layout: saved } : d))
    load()
  }

  const shown = (data?.layout.order ?? []).filter((id) => !hidden.has(id))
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
      {customizing && data && <CustomizeHome layout={data.layout} shelfNames={data.shelfNames} onSave={saveLayout} onClose={() => setCustomizing(false)} />}
      {failed && <p role="alert">{t('home.loadFailed')}</p>}
      {shown.map((id) => {
        if (id === 'libraries') return libraries.length > 1 ? <LibraryTiles key={id} libraries={libraries} /> : null
        if (isShopRow(id)) {
          if (!data?.discovery.enabled) return null
          const sources = data.discovery.sources[id] ?? 0
          // Only admins can turn sources on, so only they see an empty row with a hint.
          if (!sources && !isAdmin) return null
          return <DiscoveryRow key={id} shelf={id} title={rowTitle(id)} hasSources={sources > 0} isAdmin={isAdmin} />
        }
        const row = libraryRows.get(id)
        if (id === 'highlight') return row ? <DailyHighlight key={id} title={rowTitle(id)} /> : null
        if (id === 'time-to-read') return row ? <TimeToRead key={id} title={rowTitle(id)} /> : null
        return row ? <WorkRow key={id} row={row} /> : null
      })}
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
