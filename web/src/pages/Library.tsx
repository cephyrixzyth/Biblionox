import type { LibrarySummary, WorkRules, WorkSummary } from '@biblionox/api-client'
import { useEffect, useState, type FormEvent } from 'react'
import { LayoutGrid, LibraryBig, List, ListFilter } from 'lucide-react'
import { libraryIcon } from '../components/Sidebar'
import { WorkCard, WorkRow } from '../components/WorkCard'
import { ActiveFilters, filterCount } from '../library/ActiveFilters'
import { CoverSize } from '../library/CoverSize'
import { LetterStrip } from '../library/LetterStrip'
import { PickForMe } from '../library/PickForMe'
import { WishFor } from '../library/WishFor'
import { SelectionBar } from '../library/SelectionBar'
import { useSelection } from '../library/selection'
import { useApp } from '../context'
import { t } from '../i18n'
import { AddBooksLink } from '../tools/AddBooks'
import { addPage, useShowing } from '../lib/pages'
import { useReaderPrefs } from '../lib/prefs'
import { rulesFromQuery, rulesToQuery } from '../library/address'
import { href, navigate, replaceAddress, type Route } from '../router'
import { RuleFields, SortField } from '../shelves/Shelves'
import { Periodicals } from './Periodicals'

const PAGE = 60

/** Books by their covers, by their spines, or as a list. */
type View = 'grid' | 'spines' | 'list'
function storedView(): View {
  const view = localStorage.getItem('biblionox.libraryView')
  return view === 'list' || view === 'spines' ? view : 'grid'
}

export function Library({ libraryId, route }: { libraryId?: string; route?: Route }) {
  const { client } = useApp()
  const [libraries, setLibraries] = useState<LibrarySummary[]>([])
  const query = route?.name === 'library' ? route.query : undefined
  const [q, setQ] = useState(() => rulesFromQuery(query).q ?? '')
  const [filters, setFilters] = useState<WorkRules>(() => ({ ...rulesFromQuery(query), q: undefined }))
  // A new address (a link, Back, or the menu) sets the filters; changes made here are written into it.
  const [from, setFrom] = useState(route)
  if (route !== from) {
    setFrom(route)
    setQ(rulesFromQuery(query).q ?? '')
    setFilters({ ...rulesFromQuery(query), q: undefined })
  }
  const [works, setWorks] = useState<WorkSummary[]>([])
  const [total, setTotal] = useState<number | null>(null)
  const [corrected, setCorrected] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [shelfName, setShelfName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [view, setView] = useState<View>(storedView)
  useEffect(() => localStorage.setItem('biblionox.libraryView', view), [view])
  const [reload, setReload] = useState(0)
  const rules: WorkRules = { ...filters, libraryId, q: q || undefined }
  const selection = useSelection(works, JSON.stringify(rules))
  // Where in the list the books shown begin, after a jump to a letter; a change of list starts over.
  const [jump, setJump] = useState({ view: '', at: 0 })
  const start = jump.view === JSON.stringify(rules) ? jump.at : 0
  const { coverSize } = useReaderPrefs()
  const inUse = filterCount(filters)
  const [showFilters, setShowFilters] = useState(inUse > 0)
  const address = rulesToQuery({ ...filters, q: q || undefined })
  useEffect(() => {
    if (route) replaceAddress(`${href.library(libraryId)}${address ? `?${address}` : ''}`)
  }, [address, libraryId, route])
  const periodicalLibrary = libraries.find((library) => library.id === libraryId && library.type === 'periodicals')

  useEffect(() => {
    client.libraries().then((r) => setLibraries(r.libraries), () => setLibraries([]))
  }, [client])

  useEffect(() => {
    if (periodicalLibrary) return
    let live = true
    const timer = setTimeout(() => {
      client.works({ ...rules, limit: PAGE, offset: start || undefined }).then(
        (r) => {
          if (!live) return
          setLoadError(null)
          setWorks(r.works)
          setTotal(r.total)
          setCorrected(r.corrected ?? null)
        },
        (e: Error) => live && setLoadError(e.message)
      )
    }, 200)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [client, libraryId, periodicalLibrary, q, JSON.stringify(filters), reload, start])

  const asked = JSON.stringify(rules)
  const stillShowing = useShowing(asked)
  async function more() {
    try {
      const r = await client.works({ ...rules, limit: PAGE, offset: start + works.length })
      if (stillShowing(asked)) setWorks((w) => addPage(w, r.works))
    } catch (e) {
      setLoadError((e as Error).message)
    }
  }

  async function saveShelf(e: FormEvent) {
    e.preventDefault()
    setError(null)
    try {
      const shelf = await client.createShelf({ name: shelfName, kind: 'smart', rules })
      navigate(href.shelf(shelf.id))
    } catch (err) {
      setError((err as Error).message)
    }
  }

  if (periodicalLibrary) return <Periodicals key={periodicalLibrary.id} libraryId={periodicalLibrary.id} name={periodicalLibrary.name} />
  const here = libraries.find((l) => l.id === libraryId)
  const Icon = here ? libraryIcon(here.type) : null
  return (
    <>
      <header className="page-head">
        <div>
          {here && (
            <p className="crumbs">
              <a href={href.library()}>{t('nav.library')}</a>
            </p>
          )}
          <h1>
            {Icon && <Icon className="h-icon" size={26} aria-hidden="true" />}
            {here?.name ?? t('nav.library')}
          </h1>
          {total !== null && <p className="muted page-sub">{t('library.count', { count: total })}</p>}
        </div>
        <AddBooksLink />
      </header>
      {libraries.length > 1 && (
        <nav className="pills" aria-label={t('nav.libraries')}>
          <a href={href.library()} aria-current={!libraryId ? 'page' : undefined}>
            {t('library.allBooks')}
          </a>
          {libraries.map((l) => {
            const LIcon = libraryIcon(l.type)
            return (
              <a key={l.id} href={href.library(l.id)} aria-current={l.id === libraryId ? 'page' : undefined}>
                <LIcon size={15} aria-hidden="true" /> {l.name}
              </a>
            )
          })}
        </nav>
      )}
      <div className="toolbar">
        <input type="search" placeholder={t('library.search')} aria-label={t('library.search')} value={q} onChange={(e) => setQ(e.target.value)} />
        <SortField value={filters.sort} onChange={(sort) => setFilters((f) => ({ ...f, sort }))} />
        <button type="button" aria-expanded={showFilters} aria-controls="library-filters" onClick={() => setShowFilters((v) => !v)}>
          <ListFilter size={16} aria-hidden="true" /> {inUse ? t('filters.withCount', { count: inUse }) : t('shelves.filters')}
        </button>
        <PickForMe key={JSON.stringify(rules)} rules={rules} />
        <WishFor />
        <button type="button" aria-pressed={selection.selecting} onClick={selection.selecting ? selection.stop : selection.start}>
          {t('select.start')}
        </button>
        <div className="toolbar-end">
          {view === 'grid' && <CoverSize />}
          <div className="segmented" role="group" aria-label={t('library.view')}>
            <button type="button" aria-pressed={view === 'grid'} onClick={() => setView('grid')} title={t('library.viewGrid')}>
              <LayoutGrid size={16} aria-hidden="true" />
              <span className="sr">{t('library.viewGrid')}</span>
            </button>
            <button type="button" aria-pressed={view === 'spines'} onClick={() => setView('spines')} title={t('library.viewSpines')}>
              <LibraryBig size={16} aria-hidden="true" />
              <span className="sr">{t('library.viewSpines')}</span>
            </button>
            <button type="button" aria-pressed={view === 'list'} onClick={() => setView('list')} title={t('library.viewList')}>
              <List size={16} aria-hidden="true" />
              <span className="sr">{t('library.viewList')}</span>
            </button>
          </div>
        </div>
      </div>
      {showFilters && (
        <div className="filter-panel filters" id="library-filters">
          <RuleFields rules={filters} onChange={setFilters} libraries={[]} withSearch={false} withSort={false} />
        </div>
      )}
      {(inUse > 0 || q) && (
        <ActiveFilters rules={filters} onChange={setFilters}>
          {saving ? (
            <form className="inline-form" onSubmit={saveShelf}>
              <input required aria-label={t('shelves.saveSmartName')} placeholder={t('shelves.saveSmartName')} maxLength={120} value={shelfName} onChange={(e) => setShelfName(e.target.value)} />
              <button className="primary" type="submit">
                {t('shelves.create')}
              </button>
              <button type="button" onClick={() => setSaving(false)}>
                {t('common.cancel')}
              </button>
            </form>
          ) : (
            <button type="button" className="link" onClick={() => setSaving(true)}>
              {t('shelves.saveSmart')}
            </button>
          )}
        </ActiveFilters>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {loadError && (
        <p className="error" role="alert">
          {t('error.generic', { message: loadError })}
        </p>
      )}
      {selection.selecting && <SelectionBar selection={selection} rules={rules} works={works} onChanged={() => setReload((n) => n + 1)} />}
      {corrected && <p role="status">{t('search.corrected', { q: corrected })}</p>}
      {total === 0 && <p>{t('library.empty')}</p>}
      {['title', 'author'].includes(filters.sort ?? 'title') && total !== null && total > 24 && (
        <LetterStrip
          view={`${asked}/${reload}`}
          load={() => client.libraryLetters(rules).then((r) => r.letters)}
          at={start}
          onJump={(at) => setJump({ view: asked, at })}
        />
      )}
      {start > 0 && (
        <button type="button" className="more" onClick={() => setJump({ view: asked, at: Math.max(0, start - PAGE) })}>
          {t('letters.earlier')}
        </button>
      )}
      {view !== 'list' ? (
        <ul className={view === 'spines' ? 'spine-row' : `grid covers-${coverSize}`}>
          {works.map((w) => (
            <WorkCard key={w.id} work={w} pick={selection.pick(w.id)} />
          ))}
        </ul>
      ) : (
        <ul className="work-rows">
          {works.map((w) => (
            <WorkRow key={w.id} work={w} pick={selection.pick(w.id)} />
          ))}
        </ul>
      )}
      {total !== null && start + works.length < total && (
        <button className="more" onClick={more}>
          {t('library.loadMore')}
        </button>
      )}
    </>
  )
}
