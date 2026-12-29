import { useEffect, useRef, useState } from 'react'
import { confirmStep } from '../components/ask'
import { useApp } from '../context'
import { formatDate } from '../i18n'
import { ways, type WaysKey } from '../lib/waysText'
import { href } from '../router'
import { api } from '../tools/api'
import { Notice, Section, useAction, useLoad } from '../tools/ui'
import { bookmark, pendingShared } from './shared'
import './web.css'

interface Library {
  id: string
  name: string
  type: string
}
interface Serial {
  id: string
  workId: string | null
  title: string
  author: string | null
  pages: 'auto' | 'feed' | 'page'
  paused: boolean
  checkEveryHours: number
  chapters: number
  excerpts: number
  waiting: number
  lastCheckedAt: string | null
  error: string | null
  mine: boolean
}
interface Look {
  feedUrl: string
  title: string
  author: string | null
  description: string | null
  chapters: number
  newest: string | null
  whole: boolean
  pagesAllowed: boolean
  followed: boolean
}

const EVERY = [1, 3, 6, 12, 24, 72, 168]
const hours = (n: number) => (n < 24 ? ways('web.serial.hours', { count: n }) : ways('web.serial.days', { count: Math.round(n / 24) }))

function LibraryField({ libraries, value, onChange }: { libraries: Library[]; value: string; onChange: (id: string) => void }) {
  if (libraries.length < 2) return null
  return (
    <label>
      {ways('web.library')}
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{ways('web.library.any')}</option>
        {libraries.map((l) => (
          <option key={l.id} value={l.id}>
            {l.name}
          </option>
        ))}
      </select>
    </label>
  )
}

function Articles({ libraries }: { libraries: Library[] }) {
  const list = useLoad(() => api<{ allowed: boolean; articles: { workId: string; title: string; site: string | null; savedAt: string }[] }>('/articles'))
  const [url, setUrl] = useState(pendingShared)
  const [libraryId, setLibraryId] = useState('')
  const [saved, setSaved] = useState<string | null>(null)
  const action = useAction()
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => void (live.current = false)
  }, [])
  // React won't write a javascript: address itself, and this one is ours.
  const button = useRef<HTMLAnchorElement>(null)
  useEffect(() => button.current?.setAttribute('href', bookmark(window.location.origin)), [list.data])

  const save = () =>
    action.run(async () => {
      setSaved(null)
      let state = await api<{ jobId?: string; workId?: string | null; status?: string; error?: string | null }>('/articles', 'POST', { url, libraryId: libraryId || undefined })
      const { jobId } = state
      while (jobId && !state.workId && live.current) {
        await new Promise((r) => setTimeout(r, 1000))
        state = await api(`/articles/jobs/${jobId}`)
        if (state.status === 'failed' || state.status === 'cancelled') throw new Error(state.error ?? state.status)
      }
      if (!state.workId) return
      setSaved(state.workId)
      setUrl('')
      list.reload()
    })

  return (
    <Section title={ways('web.article.title')}>
      <p>{ways('web.article.intro')}</p>
      {list.data?.allowed === false && <p>{ways('web.notAllowed')}</p>}
      {list.data?.allowed && (
        <>
          <form
            className="web-form"
            onSubmit={(e) => {
              e.preventDefault()
              void save()
            }}
          >
            <label className="web-address">
              {ways('web.article.address')}
              <input type="text" inputMode="url" autoCapitalize="none" spellCheck={false} required value={url} onChange={(e) => setUrl(e.target.value)} />
            </label>
            <LibraryField libraries={libraries} value={libraryId} onChange={setLibraryId} />
            <button type="submit" className="primary" disabled={action.busy}>
              {action.busy ? ways('web.article.saving') : ways('web.article.save')}
            </button>
          </form>
          <Notice message={action.message} />
          {saved && (
            <p role="status">
              {ways('web.article.saved')} <a href={href.work(saved)}>{ways('web.article.open')}</a>
            </p>
          )}
          <p className="muted">
            {ways('web.article.button')}{' '}
            <a ref={button} className="web-bookmark" onClick={(e) => e.preventDefault()}>
              {ways('web.article.bookmark')}
            </a>{' '}
            {ways('web.article.share')}
          </p>
        </>
      )}
      {!!list.data?.articles.length && (
        <>
          <h3>{ways('web.article.recent')}</h3>
          <ul className="tools-list">
            {list.data.articles.slice(0, 10).map((a) => (
              <li key={a.workId}>
                <a href={href.work(a.workId)}>{a.title}</a> <span className="muted">{[a.site, formatDate(a.savedAt)].filter(Boolean).join(' · ')}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Section>
  )
}

function SerialRow({ serial, onChange }: { serial: Serial; onChange: () => void }) {
  const action = useAction()
  const change = (patch: Partial<Serial>) =>
    action.run(async () => {
      await api(`/serials/${serial.id}`, 'PATCH', patch)
      onChange()
    })
  const facts = [
    ways('web.serial.chapters', { count: serial.chapters }),
    serial.waiting && ways('web.serial.waiting', { count: serial.waiting }),
    serial.excerpts && ways('web.serial.excerpts', { count: serial.excerpts }),
    serial.paused ? ways('web.serial.paused') : serial.lastCheckedAt && ways('web.serial.checked', { date: formatDate(serial.lastCheckedAt, { dateStyle: 'medium', timeStyle: 'short' }) })
  ]
  return (
    <li>
      <div>
        {serial.workId ? <a href={href.work(serial.workId)}>{serial.title}</a> : <strong>{serial.title}</strong>} {serial.author && <span className="muted">{ways('web.serial.by', { author: serial.author })}</span>}
        <p className="muted">{facts.filter(Boolean).join(' · ')}</p>
        {serial.error && <p className="tools-error">{serial.error}</p>}
      </div>
      {serial.mine && (
        <div className="web-form" role="group" aria-label={ways('web.serial.actions', { title: serial.title })}>
          <label>
            {ways('web.serial.every')}
            <select value={serial.checkEveryHours} onChange={(e) => void change({ checkEveryHours: Number(e.target.value) })}>
              {[...new Set([...EVERY, serial.checkEveryHours])].sort((a, b) => a - b).map((n) => (
                <option key={n} value={n}>
                  {hours(n)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {ways('web.serial.text')}
            <select value={serial.pages} onChange={(e) => void change({ pages: e.target.value as Serial['pages'] })}>
              {(['auto', 'feed', 'page'] as const).map((p) => (
                <option key={p} value={p}>
                  {ways(`web.serial.text.${p}` as WaysKey)}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={action.busy}
            onClick={() =>
              void action.run(async () => {
                await api(`/serials/${serial.id}/check`, 'POST')
                setTimeout(onChange, 4000)
              })
            }
          >
            {ways('web.serial.check')}
          </button>
          <button type="button" disabled={action.busy} onClick={() => void change({ paused: !serial.paused })}>
            {serial.paused ? ways('web.serial.resume') : ways('web.serial.pause')}
          </button>
          <button type="button" disabled={action.busy} onClick={() =>
              void action.run(async () => {
                if (!(await confirmStep(ways('web.serial.stopSure', { title: serial.title }), ways('web.serial.stop')))) return
                await api(`/serials/${serial.id}`, 'DELETE')
                onChange()
              })
            }>
            {ways('web.serial.stop')}
          </button>
        </div>
      )}
      <Notice message={action.message} />
    </li>
  )
}

function Serials({ libraries }: { libraries: Library[] }) {
  const list = useLoad(() => api<{ allowed: boolean; serials: Serial[] }>('/serials'))
  const [url, setUrl] = useState('')
  const [libraryId, setLibraryId] = useState('')
  const [look, setLook] = useState<Look | null>(null)
  const action = useAction()
  const reload = useRef(list.reload)
  reload.current = list.reload
  // Chapters come in the background; the list follows while there are some on the way.
  const busy = list.data?.serials.some((s) => s.waiting || (!s.lastCheckedAt && !s.error))
  useEffect(() => {
    if (!busy) return
    const timer = setInterval(() => reload.current(), 5000)
    return () => clearInterval(timer)
  }, [busy])

  return (
    <Section title={ways('web.serial.title')}>
      <p>{ways('web.serial.intro')}</p>
      {list.data?.allowed && (
        <form
          className="web-form"
          onSubmit={(e) => {
            e.preventDefault()
            void action.run(async () => {
              setLook(null)
              setLook(await api<Look>('/serials/look', 'POST', { url }))
            })
          }}
        >
          <label className="web-address">
            {ways('web.serial.address')}
            <input type="text" inputMode="url" autoCapitalize="none" spellCheck={false} required value={url} onChange={(e) => setUrl(e.target.value)} />
          </label>
          <button type="submit" disabled={action.busy}>
            {action.busy && !look ? ways('web.serial.looking') : ways('web.serial.look')}
          </button>
        </form>
      )}
      <Notice message={action.message} />
      {look && (
        <article className="tools-card">
          <h3>{look.title}</h3>
          <p className="muted">
            {[look.author && ways('web.serial.by', { author: look.author }), ways('web.serial.feedHas', { count: look.chapters }), look.newest && ways('web.serial.newest', { date: formatDate(look.newest) })].filter(Boolean).join(' · ')}
          </p>
          {look.description && <p>{look.description}</p>}
          <p>{look.whole ? ways('web.serial.whole') : look.pagesAllowed ? ways('web.serial.partly') : ways('web.serial.startsOnly')}</p>
          {look.followed ? (
            <p>{ways('web.serial.already')}</p>
          ) : (
            <div className="web-form">
              <LibraryField libraries={libraries} value={libraryId} onChange={setLibraryId} />
              <button
                type="button"
                className="primary"
                disabled={action.busy}
                onClick={() =>
                  void action.run(async () => {
                    await api('/serials', 'POST', { url: look.feedUrl, libraryId: libraryId || undefined })
                    setLook(null)
                    setUrl('')
                    list.reload()
                    return ways('web.serial.followed')
                  })
                }
              >
                {ways('web.serial.follow')}
              </button>
            </div>
          )}
        </article>
      )}
      {list.data && !list.data.serials.length && <p>{ways('web.serial.none')}</p>}
      <ul className="tools-list">
        {list.data?.serials.map((s) => (
          <SerialRow key={s.id} serial={s} onChange={list.reload} />
        ))}
      </ul>
    </Section>
  )
}

/** Books made from web pages: single articles, and serials that grow. */
export function FromWebPage() {
  const { client } = useApp()
  const libraries = useLoad(() => client.libraries())
  const books = (libraries.data?.libraries ?? []).filter((l) => ['books', 'periodicals'].includes(l.type))
  return (
    <>
      <Articles libraries={books} />
      <Serials libraries={books} />
    </>
  )
}
