import { useEffect, useRef, useState, type FormEvent } from 'react'
import { confirmStep } from '../components/ask'
import { useApp } from '../context'
import { formatNumber } from '../i18n'
import { ways } from '../lib/waysText'
import { href } from '../router'
import { api, apiPicture } from '../tools/api'
import { Notice, Section, useAction, useLoad } from '../tools/ui'
import './web.css'

interface Catalogue {
  id: string
  name: string
  url?: string
  username?: string
  password?: string
}
interface Link {
  title: string
  url: string
  about?: string
  count?: number
}
interface Book {
  id: string
  title: string
  authors: string[]
  summary?: string
  language?: string
  publisher?: string
  published?: string
  series?: { name: string; position?: string }
  subjects: string[]
  cover?: string
  coverThrough: boolean
  files: { url: string; format: string; size?: number }[]
  elsewhere?: string
  workId: string | null
}
interface Page {
  title: string
  places: Link[]
  books: Book[]
  filters: { group: string; links: (Link & { active: boolean })[] }[]
  next?: string
  previous?: string
  total?: number
  search: string | null
}
/** A step on the way from a catalogue's front page to where someone is. */
interface Step {
  title: string
  at?: string
  words?: string
}

const size = (bytes: number) => (bytes > 1e6 ? `${formatNumber(bytes / 1e6, { maximumFractionDigits: 1 })} MB` : `${formatNumber(Math.ceil(bytes / 1000))} kB`)

function Cover({ catalogueId, book }: { catalogueId: string; book: Book }) {
  const [src, setSrc] = useState(book.coverThrough ? '' : (book.cover ?? ''))
  useEffect(() => {
    if (!book.coverThrough || !book.cover) return
    let made = ''
    let live = true
    apiPicture(`/catalogues/${catalogueId}/cover?at=${encodeURIComponent(book.cover)}`).then(
      (url) => {
        made = url
        if (live) setSrc(url)
        else URL.revokeObjectURL(url)
      },
      () => undefined
    )
    return () => {
      live = false
      if (made) URL.revokeObjectURL(made)
    }
  }, [catalogueId, book])
  return <div className="catalogue-cover">{src && <img src={src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setSrc('')} />}</div>
}

function BookEntry({ catalogueId, book, mayAdd, libraryId }: { catalogueId: string; book: Book; mayAdd: boolean; libraryId: string }) {
  const action = useAction()
  const [workId, setWorkId] = useState(book.workId)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => void (live.current = false)
  }, [])
  const add = (file: Book['files'][number]) =>
    action.run(async () => {
      const { jobId } = await api<{ jobId: string }>(`/catalogues/${catalogueId}/add`, 'POST', { url: file.url, format: file.format, libraryId: libraryId || undefined, book })
      while (live.current) {
        await new Promise((r) => setTimeout(r, 1000))
        const job = await api<{ status: string; error: string | null; workId: string | null }>(`/catalogues/jobs/${jobId}`)
        if (job.status === 'failed' || job.status === 'cancelled') throw new Error(job.error ?? job.status)
        if (job.workId) {
          setWorkId(job.workId)
          return ways('cat.added')
        }
      }
    })
  const facts = [book.series && [book.series.name, book.series.position].filter(Boolean).join(' '), book.published?.slice(0, 4), book.publisher, book.language].filter(Boolean)
  return (
    <li className="catalogue-book">
      <Cover catalogueId={catalogueId} book={book} />
      <div>
        <h3>{book.title}</h3>
        <p className="muted">{[book.authors.join(', '), ...facts].filter(Boolean).join(' · ')}</p>
        {book.summary && (
          <details>
            <summary>{ways('cat.about')}</summary>
            <p className="catalogue-summary">{book.summary}</p>
          </details>
        )}
        <div className="web-form" role="group" aria-label={ways('cat.actions', { title: book.title })}>
          {workId && <a href={href.work(workId)}>{ways('cat.open')}</a>}
          {mayAdd &&
            book.files.slice(0, 5).map((f, i) => (
              <button key={f.url} type="button" className={i === 0 && !workId ? 'primary' : undefined} disabled={action.busy} onClick={() => void add(f)}>
                {ways('cat.add', { format: f.format.toUpperCase() })}
                {f.size ? ` (${size(f.size)})` : ''}
              </button>
            ))}
          {!book.files.length &&
            (book.elsewhere ? (
              <a href={book.elsewhere} target="_blank" rel="noreferrer">
                {ways('cat.elsewhere')}
              </a>
            ) : (
              <span className="muted">{ways('cat.noFile')}</span>
            ))}
        </div>
        {action.busy && <p role="status">{ways('cat.adding')}</p>}
        <Notice message={action.message} />
      </div>
    </li>
  )
}

function Browser({ catalogue, mayAdd }: { catalogue: Catalogue; mayAdd: boolean }) {
  const { client } = useApp()
  const libraries = useLoad(() => client.libraries()).data?.libraries ?? []
  const [libraryId, setLibraryId] = useState('')
  const [trail, setTrail] = useState<Step[]>([{ title: catalogue.name }])
  const [page, setPage] = useState<Page | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(true)
  // Kept from the front page: many catalogues offer the search only there.
  const search = useRef<string | null>(null)
  const [words, setWords] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  const here = trail.at(-1)!

  useEffect(() => {
    let live = true
    setBusy(true)
    setError('')
    const q = new URLSearchParams()
    if (here.at) q.set('at', here.at)
    if (here.words && search.current) {
      q.set('q', here.words)
      q.set('search', search.current)
    }
    api<Page>(`/catalogues/${catalogue.id}/page?${q}`)
      .then(
        (p) => {
          if (!live) return
          search.current = p.search ?? search.current
          setPage(p)
          if (trail.length > 1) heading.current?.focus()
        },
        (err: Error) => live && setError(err.message)
      )
      .finally(() => live && setBusy(false))
    return () => void (live = false)
    // The trail changes whenever the place does.
  }, [catalogue.id, trail])

  const go = (step: Step) => setTrail((t) => [...t, step])
  /** Another page or order of the same list takes its place, so the trail doesn't fill with pages. */
  const swap = (at: string) => setTrail((t) => [...t.slice(0, -1), { title: t.at(-1)!.title, at }])
  return (
    <Section title={here.title}>
      {trail.length > 1 && (
        <nav aria-label={ways('cat.trail')} className="catalogue-trail">
          {trail.slice(0, -1).map((s, i) => (
            <button key={i} type="button" className="link" onClick={() => setTrail((t) => t.slice(0, i + 1))}>
              {s.title}
            </button>
          ))}
        </nav>
      )}
      <div className="web-form">
        {search.current && (
          <form
            className="web-form"
            role="search"
            onSubmit={(e) => {
              e.preventDefault()
              if (words.trim()) setTrail((t) => [t[0], { title: ways('cat.found', { words: words.trim() }), words: words.trim() }])
            }}
          >
            <label>
              {ways('cat.search', { name: catalogue.name })}
              <input type="search" value={words} onChange={(e) => setWords(e.target.value)} />
            </label>
            <button type="submit" disabled={busy}>
              {ways('cat.searchRun')}
            </button>
          </form>
        )}
        {mayAdd && libraries.length > 1 && (
          <label>
            {ways('web.library')}
            <select value={libraryId} onChange={(e) => setLibraryId(e.target.value)}>
              <option value="">{ways('web.library.any')}</option>
              {libraries.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {page?.filters.map((f) => (
          <label key={f.group}>
            {f.group || ways('cat.narrow')}
            <select value={f.links.find((l) => l.active)?.url ?? ''} onChange={(e) => e.target.value && swap(e.target.value)}>
              {!f.links.some((l) => l.active) && <option value="">{ways('cat.all')}</option>}
              {f.links.map((l) => (
                <option key={l.url} value={l.url}>
                  {l.count ? `${l.title} (${formatNumber(l.count)})` : l.title}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      <h3 ref={heading} tabIndex={-1} className="catalogue-heading">
        {busy ? ways('cat.loading') : page?.total ? ways('cat.total', { count: page.total }) : (page?.title ?? '')}
      </h3>
      {error && (
        <p role="alert" className="tools-error">
          {error}
        </p>
      )}
      {page && !error && (
        <div aria-busy={busy}>
          {!!page.places.length && (
            <ul className="tools-list">
              {page.places.map((p, i) => (
                <li key={`${p.url} ${i}`}>
                  <button type="button" className="link" disabled={busy} onClick={() => go({ title: p.title, at: p.url })}>
                    {p.title}
                  </button>{' '}
                  {p.count ? <span className="muted">{formatNumber(p.count)}</span> : null}
                  {p.about && <p className="muted">{p.about}</p>}
                </li>
              ))}
            </ul>
          )}
          {!!page.books.length && (
            <ul className="catalogue-books">
              {page.books.map((b, i) => (
                <BookEntry key={`${here.at ?? here.words ?? ''} ${b.id} ${i}`} catalogueId={catalogue.id} book={b} mayAdd={mayAdd} libraryId={libraryId} />
              ))}
            </ul>
          )}
          {!page.books.length && !page.places.length && !busy && <p>{ways('cat.empty')}</p>}
          {(page.previous || page.next) && (
            <div className="web-form">
              <button type="button" disabled={busy || !page.previous} onClick={() => swap(page.previous!)}>
                {ways('cat.previous')}
              </button>
              <button type="button" disabled={busy || !page.next} onClick={() => swap(page.next!)}>
                {ways('cat.next')}
              </button>
            </div>
          )}
        </div>
      )}
    </Section>
  )
}

function Edit({ catalogue, onSaved }: { catalogue?: Catalogue; onSaved: (c: Catalogue) => void }) {
  const action = useAction()
  const save = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = e.currentTarget
    const body = Object.fromEntries(new FormData(form))
    void action.run(async () => {
      const c = await api<Catalogue>(catalogue ? `/catalogues/${catalogue.id}` : '/catalogues', catalogue ? 'PATCH' : 'POST', body)
      if (!catalogue) form.reset()
      onSaved(c)
      return ways('cat.saved', { name: c.name })
    })
  }
  return (
    <form className="web-form" onSubmit={save}>
      <label className="web-address">
        {ways('cat.address')}
        <input name="url" inputMode="url" autoCapitalize="none" spellCheck={false} required defaultValue={catalogue?.url} placeholder="https://" />
      </label>
      <label>
        {ways('cat.name')}
        <input name="name" defaultValue={catalogue?.name} />
      </label>
      <label>
        {ways('cat.username')}
        <input name="username" autoComplete="off" defaultValue={catalogue?.username} />
      </label>
      <label>
        {ways('cat.password')}
        <input name="password" type="password" autoComplete="new-password" defaultValue={catalogue?.password} />
      </label>
      <button type="submit" disabled={action.busy}>
        {catalogue ? ways('cat.save') : ways('cat.addCatalogue')}
      </button>
      <Notice message={action.message} />
    </form>
  )
}

/** Browsing other book catalogues, and adding books from them. */
export function CataloguesPage() {
  const { user } = useApp()
  const admin = user?.role === 'admin'
  const list = useLoad(() => api<{ allowed: boolean; mayAdd: boolean; catalogues: Catalogue[] }>('/catalogues'))
  const [open, setOpen] = useState<string | null>(null)
  const action = useAction()
  const all = list.data?.catalogues ?? []
  const shown = all.find((c) => c.id === open) ?? (all.length === 1 && !admin ? all[0] : undefined)
  const remove = (c: Catalogue) =>
    action.run(async () => {
      if (!(await confirmStep(ways('cat.removeSure', { name: c.name }), ways('cat.remove')))) return
      await api(`/catalogues/${c.id}`, 'DELETE')
      list.reload()
    })
  return (
    <>
      <Section title={ways('cat.title')}>
        <p>{ways('cat.intro')}</p>
        {list.data?.allowed === false && <p>{ways('cat.notAllowed')}</p>}
        {list.data?.allowed && !all.length && <p>{admin ? ways('cat.noneAdmin') : ways('cat.none')}</p>}
        <ul className="tools-list">
          {all.map((c) => (
            <li key={c.id}>
              <div className="web-form">
                <strong>{c.name}</strong>
                <button type="button" className={shown?.id === c.id ? undefined : 'primary'} aria-pressed={shown?.id === c.id} onClick={() => setOpen(shown?.id === c.id ? null : c.id)}>
                  {shown?.id === c.id ? ways('cat.close') : ways('cat.browse')}
                </button>
                {admin && (
                  <button type="button" disabled={action.busy} onClick={() => void remove(c)}>
                    {ways('cat.remove')}
                  </button>
                )}
              </div>
              {admin && (
                <details>
                  <summary>{ways('cat.settings')}</summary>
                  <Edit catalogue={c} onSaved={list.reload} />
                </details>
              )}
            </li>
          ))}
        </ul>
        <Notice message={action.message} />
        {admin && (
          <details open={!all.length && !!list.data}>
            <summary>{ways('cat.addCatalogue')}</summary>
            <p className="muted">{ways('cat.addHelp')}</p>
            <Edit
              onSaved={(c) => {
                list.reload()
                setOpen(c.id)
              }}
            />
          </details>
        )}
      </Section>
      {shown && <Browser key={shown.id} catalogue={shown} mayAdd={!!list.data?.mayAdd} />}
    </>
  )
}
