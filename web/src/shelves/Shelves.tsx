import { addPage } from '../lib/pages'
import type { LibrarySummary, ShelfPage, ShelfSummary, WorkRules, WorkSummary } from '@biblionox/api-client'
import { Sparkles } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Cover, WorkCard } from '../components/WorkCard'
import { confirmRemove } from '../components/ask'
import { useApp } from '../context'
import { ways } from '../lib/waysText'
import { ActiveFilters } from '../library/ActiveFilters'
import { MoreFilters } from '../library/MoreFilters'
import { t, type StringKey } from '../i18n'
import { useCrumb } from '../lib/crumb'
import { href, navigate } from '../router'
import { ShareLinks } from '../share/ShareLinks'
import { ot } from '../lib/orderText'
import type { Piece } from '../readers/setlist'
import { api } from '../tools/api'
import { ArrangeShelf } from './ArrangeShelf'

const PAGE = 60
const FORMATS = ['ebook', 'audiobook', 'comic', 'physical'] as const
const STATES = ['unread', 'want', 'reading', 'paused', 'finished', 'dnf'] as const

/** The filter choices a smart shelf and the library list share. */
export function RuleFields({ rules, onChange, libraries, withSearch = true, withSort = true }: { rules: WorkRules; onChange: (r: WorkRules) => void; libraries: LibrarySummary[]; withSearch?: boolean; withSort?: boolean }) {
  const set = (patch: Partial<WorkRules>) => onChange({ ...rules, ...patch })
  return (
    <>
      {withSearch && (
        <label>
          {t('shelves.titleContains')}
          <input value={rules.q ?? ''} onChange={(e) => set({ q: e.target.value || undefined })} />
        </label>
      )}
      {libraries.length > 1 && (
        <label>
          {t('nav.library')}
          <select value={rules.libraryId ?? ''} onChange={(e) => set({ libraryId: e.target.value || undefined })}>
            <option value="">{t('library.all')}</option>
            {libraries.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        {t('shelves.format')}
        <select value={rules.format ?? ''} onChange={(e) => set({ format: (e.target.value || undefined) as WorkRules['format'] })}>
          <option value="">{t('shelves.anyFormat')}</option>
          {FORMATS.map((f) => (
            <option key={f} value={f}>
              {t(`format.${f}` as StringKey)}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t('shelves.status')}
        <select value={rules.status ?? ''} onChange={(e) => set({ status: (e.target.value || undefined) as WorkRules['status'] })}>
          <option value="">{t('shelves.anyStatus')}</option>
          {STATES.map((s) => (
            <option key={s} value={s}>
              {t(`shelves.status.${s}` as StringKey)}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t('shelves.minRating')}
        <select value={rules.minRating ?? ''} onChange={(e) => set({ minRating: e.target.value ? Number(e.target.value) : undefined })}>
          <option value="">{t('shelves.anyRating')}</option>
          {[5, 4, 3, 2, 1].map((n) => (
            <option key={n} value={n}>
              {t('shelves.atLeastStars', { n: String(n) })}
            </option>
          ))}
        </select>
      </label>
      <label className="checkbox">
        <input type="checkbox" checked={!!rules.favourite} onChange={(e) => set({ favourite: e.target.checked || undefined })} /> {t('shelves.favouritesOnly')}
      </label>
      <label>
        {t('shelves.added')}
        <select value={rules.addedWithinDays ?? ''} onChange={(e) => set({ addedWithinDays: e.target.value ? Number(e.target.value) : undefined })}>
          <option value="">{t('shelves.addedAny')}</option>
          {[7, 30, 90, 365].map((d) => (
            <option key={d} value={d}>
              {t('shelves.addedWithin', { days: String(d) })}
            </option>
          ))}
        </select>
      </label>
      <MoreFilters rules={rules} set={set} />
      {withSort && <SortField value={rules.sort} onChange={(sort) => set({ sort })} />}
    </>
  )
}

/** The order books are listed in. */
export function SortField({ value, onChange }: { value: WorkRules['sort']; onChange: (sort: WorkRules['sort']) => void }) {
  return (
    <label>
      {t('shelves.sort')}
      <select value={value ?? 'title'} onChange={(e) => onChange(e.target.value as WorkRules['sort'])}>
        <option value="title">{t('shelves.sort.title')}</option>
        <option value="author">{t('shelves.sort.author')}</option>
        <option value="added">{t('shelves.sort.added')}</option>
        <option value="rating">{t('shelves.sort.rating')}</option>
        <option value="ddc">{ways('classes.byDdc')}</option>
        <option value="lcc">{ways('classes.byLcc')}</option>
      </select>
    </label>
  )
}

/** Shelves as piles of covers. */
function ShelfGrid({ shelves, all }: { shelves: ShelfSummary[]; all: ShelfSummary[] }) {
  return (
    <ul className="people-grid">
      {shelves.map((s) => {
        const inside = all.filter((x) => x.parentId === s.id).length
        return (
          <li key={s.id}>
            <a href={href.shelf(s.id)}>
              <span className={`stack stack-${Math.max(1, s.covers?.length ?? 0)}`} aria-hidden="true">
                {(s.covers?.length ? s.covers : [s.id]).map((id) => (
                  <Cover key={id} work={{ id, title: s.name }} size="sm" />
                ))}
              </span>
              <span className="card-title">
                {s.kind === 'smart' && <Sparkles className="inline-icon" size={14} aria-hidden="true" />}
                {s.name}
              </span>
              <span className="card-by">{t(s.kind === 'smart' ? 'shelves.smartCount' : 'library.count', { count: s.books })}</span>
              {inside > 0 && <span className="card-by">{t('shelves.insideCount', { count: inside })}</span>}
            </a>
          </li>
        )
      })}
    </ul>
  )
}

/** A shelf's own shelves, however deep: it can't stand in one of them. */
function below(id: string, all: ShelfSummary[]): Set<string> {
  const out = new Set([id])
  for (let before = 0; before < out.size; ) {
    before = out.size
    for (const s of all) if (s.parentId && out.has(s.parentId)) out.add(s.id)
  }
  return out
}

function InsideField({ value, onChange, choices }: { value: string | null; onChange: (id: string | null) => void; choices: ShelfSummary[] }) {
  return (
    <label>
      {t('shelves.inside')}
      <select value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">{t('shelves.insideNone')}</option>
        {[...choices].sort((a, b) => a.name.localeCompare(b.name)).map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </select>
    </label>
  )
}

/** Every shelf, and a form for a new one. */
export function ShelvesPage() {
  const { client } = useApp()
  const [shelves, setShelves] = useState<ShelfSummary[] | null>(null)
  const [libraries, setLibraries] = useState<LibrarySummary[]>([])
  const [name, setName] = useState('')
  const [kind, setKind] = useState<'manual' | 'smart'>('manual')
  const [rules, setRules] = useState<WorkRules>({})
  const [parentId, setParentId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    client.shelves().then((r) => setShelves(r.shelves), (e) => setError((e as Error).message))
    client.libraries().then((r) => setLibraries(r.libraries), () => setLibraries([]))
  }, [client])

  async function create(e: FormEvent) {
    e.preventDefault()
    setError(null)
    try {
      const shelf = await client.createShelf({ ...(kind === 'smart' ? { name, kind, rules } : { name, kind }), ...(parentId ? { parentId } : {}) })
      navigate(href.shelf(shelf.id))
    } catch (err) {
      setError((err as Error).message)
    }
  }

  return (
    <>
      <h1>{t('nav.shelves')}</h1>
      <p className="muted">{t('shelves.intro')}</p>
      {shelves === null && !error && <p className="muted">{t('common.loading')}</p>}
      {shelves?.length === 0 && <p>{t('shelves.none')}</p>}
      {!!shelves?.length && (
        <ShelfGrid shelves={shelves.filter((s) => !s.parentId)} all={shelves} />
      )}
      <form className="admin-form" onSubmit={create}>
        <h2>{t('shelves.new')}</h2>
        <label>
          {t('shelves.name')}
          <input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {!!shelves?.length && <InsideField value={parentId} onChange={setParentId} choices={shelves} />}
        <fieldset>
          <legend>{t('shelves.kind')}</legend>
          <label className="inline">
            <input type="radio" name="kind" checked={kind === 'manual'} onChange={() => setKind('manual')} /> {t('shelves.kind.manual')}
          </label>
          <label className="inline">
            <input type="radio" name="kind" checked={kind === 'smart'} onChange={() => setKind('smart')} /> {t('shelves.kind.smart')}
          </label>
        </fieldset>
        {kind === 'smart' && (
          <fieldset>
            <legend>{t('shelves.rules')}</legend>
            <div className="filters">
              <RuleFields rules={rules} onChange={setRules} libraries={libraries} />
              <ActiveFilters rules={rules} onChange={setRules} />
            </div>
          </fieldset>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="primary" type="submit">
          {t('shelves.create')}
        </button>
      </form>
    </>
  )
}

/** One shelf: its books, and ways to rename, change or remove it. */
export function Shelf({ id }: { id: string }) {
  const { client } = useApp()
  const [shelf, setShelf] = useState<ShelfPage | null>(null)
  useCrumb(shelf?.name)
  const [works, setWorks] = useState<WorkSummary[]>([])
  const [all, setAll] = useState<ShelfSummary[]>([])
  const [parentId, setParentId] = useState<string | null>(null)
  const [missing, setMissing] = useState(false)
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState('')
  const [rules, setRules] = useState<WorkRules>({})
  const [libraries, setLibraries] = useState<LibrarySummary[]>([])
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const [arranging, setArranging] = useState(false)

  useEffect(() => {
    client.shelf(id, { limit: PAGE }).then(
      (s) => {
        setShelf(s)
        setWorks(s.works)
      },
      () => setMissing(true)
    )
    client.shelves().then((r) => setAll(r.shelves), () => setAll([]))
  }, [client, id, tick])
  useEffect(() => {
    client.libraries().then((r) => setLibraries(r.libraries), () => setLibraries([]))
  }, [client])

  if (missing) return <p>{t('shelves.notFound')}</p>
  if (!shelf) return <p className="muted">{t('common.loading')}</p>

  async function save(e: FormEvent) {
    e.preventDefault()
    setError(null)
    try {
      await client.updateShelf(id, { name, parentId, ...(shelf!.kind === 'smart' ? { rules } : {}) })
      setEditing(false)
      setTick((n) => n + 1)
    } catch (err) {
      setError((err as Error).message)
    }
  }

  async function remove() {
    if (!(await confirmRemove(t('shelves.removeConfirm', { name: shelf!.name }), t('shelves.remove')))) return
    setError(null)
    try {
      await client.deleteShelf(id)
      navigate(href.page('shelves'))
    } catch (err) {
      setError((err as Error).message)
    }
  }

  async function play() {
    setError(null)
    try {
      const { pieces } = await api<{ pieces: Piece[] }>(`/shelves/${encodeURIComponent(id)}/setlist`)
      if (pieces.length) navigate(href.setlist(pieces[0], id))
      else setError(ot('setlist.none'))
    } catch (err) {
      setError((err as Error).message)
    }
  }

  async function takeOff(work: WorkSummary) {
    setError(null)
    try {
      await client.removeFromShelf(id, work.id)
      setWorks((list) => list.filter((w) => w.id !== work.id))
      setShelf((s) => (s ? { ...s, total: s.total - 1 } : s))
    } catch (err) {
      setError((err as Error).message)
    }
  }

  const parent = all.find((s) => s.id === shelf.parentId)
  const own = below(id, all)
  const inside = all.filter((s) => s.parentId === id)
  return (
    <>
      <p className="crumbs">
        <a href={href.page('shelves')}>{t('nav.shelves')}</a>
      </p>
      <h1>{shelf.name}</h1>
      {parent && (
        <p className="muted">
          {t('shelves.inside')} <a href={href.shelf(parent.id)}>{parent.name}</a>
        </p>
      )}
      <div className="toolbar">
        <span className="muted">
          {t(shelf.kind === 'smart' ? 'shelves.kind.smart' : 'shelves.kind.manual')} · {t('library.count', { count: shelf.total })}
        </span>
        {!editing && (
          <button
            onClick={() => {
              setName(shelf.name)
              setRules(shelf.rules ?? {})
              setParentId(shelf.parentId ?? null)
              setEditing(true)
            }}
          >
            {t(shelf.kind === 'smart' ? 'shelves.edit' : 'shelves.rename')}
          </button>
        )}
        {shelf.kind === 'manual' && shelf.total > 1 && !arranging && (
          <button type="button" onClick={() => setArranging(true)}>
            {ot('arrange')}
          </button>
        )}
        {shelf.total > 0 && (
          <button type="button" onClick={() => void play()}>
            {ot('setlist.play')}
          </button>
        )}
        <ShareLinks shelfId={id} />
        <button className="danger" onClick={remove}>
          {t('shelves.remove')}
        </button>
      </div>
      {editing && (
        <form className="admin-form" onSubmit={save}>
          <label>
            {t('shelves.name')}
            <input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          {(all.length > own.size || parentId) && <InsideField value={parentId} onChange={setParentId} choices={all.filter((s) => !own.has(s.id))} />}
          {shelf.kind === 'smart' && (
            <fieldset>
              <legend>{t('shelves.rules')}</legend>
              <div className="filters">
                <RuleFields rules={rules} onChange={setRules} libraries={libraries} />
                <ActiveFilters rules={rules} onChange={setRules} />
              </div>
            </fieldset>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="actions">
            <button className="primary" type="submit">
              {t('common.save')}
            </button>
            <button type="button" onClick={() => setEditing(false)}>
              {t('common.cancel')}
            </button>
          </div>
        </form>
      )}
      {inside.length > 0 && (
        <section aria-label={t('shelves.insideList')}>
          <h2>{t('shelves.insideList')}</h2>
          <ShelfGrid shelves={inside} all={all} />
        </section>
      )}
      {shelf.total === 0 && inside.length === 0 && <p>{t(shelf.kind === 'smart' ? 'shelves.emptySmart' : 'shelves.emptyManual')}</p>}
      {arranging && (
        <ArrangeShelf
          id={id}
          onDone={() => {
            setArranging(false)
            setTick((n) => n + 1)
          }}
          onCancel={() => setArranging(false)}
        />
      )}
      <ul className="grid" hidden={arranging}>
        {works.map((w) => (
          <WorkCard key={w.id} work={w}>
            {shelf.kind === 'manual' && (
              <button className="link" onClick={() => takeOff(w)} aria-label={t('shelves.takeOffNamed', { title: w.title })}>
                {t('shelves.takeOff')}
              </button>
            )}
          </WorkCard>
        ))}
      </ul>
      {!arranging && works.length < shelf.total && (
        <button className="more" onClick={() => client.shelf(id, { limit: PAGE, offset: works.length }).then((s) => setWorks((old) => addPage(old, s.works)), (e: Error) => setError(e.message))}>
          {t('library.loadMore')}
        </button>
      )}
      {!editing && error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  )
}

/** On a book's page: tick the manual shelves it belongs on, or start a new shelf with it. */
export function ShelfPicker({ workId }: { workId: string }) {
  const { client } = useApp()
  const [shelves, setShelves] = useState<ShelfSummary[] | null>(null)
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const load = () => client.shelves(workId).then((r) => setShelves(r.shelves.filter((s) => s.kind === 'manual')), () => setShelves([]))
  useEffect(() => {
    load()
  }, [client, workId])
  if (!shelves) return null

  async function toggle(s: ShelfSummary) {
    setError(null)
    try {
      if (s.contains) await client.removeFromShelf(s.id, workId)
      else await client.addToShelf(s.id, workId)
      setShelves((list) => list!.map((x) => (x.id === s.id ? { ...x, contains: !s.contains } : x)))
    } catch (err) {
      setError((err as Error).message)
    }
  }

  async function create(e: FormEvent) {
    e.preventDefault()
    if (!name.trim()) return
    setError(null)
    try {
      await client.createShelf({ name, kind: 'manual', workIds: [workId] })
      setName('')
      await load()
    } catch (err) {
      setError((err as Error).message)
    }
  }

  return (
    <details className="shelf-picker">
      <summary>{t('shelves.onShelves', { count: shelves.filter((s) => s.contains).length })}</summary>
      <fieldset>
        <legend className="sr-only">{t('nav.shelves')}</legend>
        {shelves.map((s) => (
          <label key={s.id} className="inline">
            <input type="checkbox" checked={!!s.contains} onChange={() => toggle(s)} /> {s.name}
          </label>
        ))}
      </fieldset>
      <form onSubmit={create} className="inline-form">
        <input aria-label={t('shelves.newName')} placeholder={t('shelves.newName')} maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
        <button type="submit">{t('shelves.addToNew')}</button>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </details>
  )
}
