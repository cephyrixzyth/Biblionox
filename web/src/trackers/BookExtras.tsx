import { ChangeList } from './ChangeList'
import { useState } from 'react'
import { useApp } from '../context'
import { href } from '../router'
import { api } from '../tools/api'
import { Notice, useAction, useLoad } from '../tools/ui'
import { joinNames, splitNames } from '../lib/names'
import { tr, type TrackerKey } from './strings'

interface TrackerLine {
  accountId: string
  service: string
  link: { status: string; url: string | null; remoteId: string | null } | null
}

/** Where this book is tracked, with links to the entries on each service. */
export function BookTrackers({ workId }: { workId: string }) {
  const { data } = useLoad(() => api<{ trackers: TrackerLine[] }>(`/works/${workId}/trackers`), [workId])
  const lines = (data?.trackers ?? []).filter((t) => t.link && t.link.status !== 'ignored')
  if (!lines.length) return null
  return (
    <p className="muted">
      {tr('book.trackers')}{' '}
      {lines.map((t, i) => (
        <span key={t.accountId}>
          {i > 0 && ' · '}
          {t.link!.status === 'linked' ? (
            t.link!.url ? (
              <a href={t.link!.url} target="_blank" rel="noreferrer">
                {t.service}
              </a>
            ) : (
              t.service
            )
          ) : (
            <a href={href.page('trackers')}>{tr('book.needsMatch', { service: t.service })}</a>
          )}
        </span>
      ))}
    </p>
  )
}

interface Effective {
  title: string
  subtitle?: string
  authors: string[]
  narrators: string[]
  description?: string
  publisher?: string
  publishedDate?: string
  language?: string
  subjects: string[]
  series?: { name: string; position?: string }
  isbn?: string
  asin?: string
  ddc?: string
  lcc?: string
  sources: Record<string, string>
}
interface Candidate {
  provider: string
  title: string
  subtitle?: string
  authors?: string[]
  narrators?: string[]
  publishedDate?: string
  publisher?: string
  coverUrl?: string
  series?: { name: string; position?: string }[]
  issueNumber?: string
  confidence?: number
}

const LIST_FIELDS = ['authors', 'narrators', 'subjects'] as const
const TEXT_FIELDS = ['title', 'subtitle', 'publisher', 'publishedDate', 'language', 'isbn', 'asin', 'ddc', 'lcc'] as const

const sourceLabel = (s: string | undefined) => {
  if (!s) return ''
  if (s === 'user') return tr('meta.source', { source: tr('meta.source.user') })
  if (s === 'file') return tr('meta.source', { source: tr('meta.source.file') })
  return tr('meta.source', { source: s.replace(/^provider:(builtin\.)?/, '') })
}

/** For admins: edit the details, pick a match from the metadata sources, write the details into the files. */
export function BookDetailsPanel({ workId, onChange }: { workId: string; onChange: () => void }) {
  const { user } = useApp()
  const [open, setOpen] = useState(false)
  if (user.role !== 'admin') return null
  return (
    <section className="edition" aria-label={tr('meta.title')}>
      <button className="tools-link" aria-expanded={open} onClick={() => setOpen(!open)}>
        {tr('meta.title')}
      </button>
      {open && <Details workId={workId} onChange={onChange} />}
    </section>
  )
}

function Details({ workId, onChange }: { workId: string; onChange: () => void }) {
  const meta = useLoad(() => api<{ effective: Effective; writeFiles: boolean }>(`/works/${workId}/metadata`), [workId])
  const [editing, setEditing] = useState(false)
  const [version, setVersion] = useState(0)
  const [form, setForm] = useState<Record<string, string>>({})
  const [candidates, setCandidates] = useState<Candidate[] | null>(null)
  const [errors, setErrors] = useState<{ provider: string; error: string }[]>([])
  const [query, setQuery] = useState('')
  const action = useAction()
  const e = meta.data?.effective
  if (!e) return meta.error ? <p className="tools-error">{meta.error}</p> : null

  const startEdit = () => {
    const f: Record<string, string> = {}
    for (const k of TEXT_FIELDS) f[k] = (e[k] as string | undefined) ?? ''
    for (const k of LIST_FIELDS) f[k] = joinNames(e[k])
    f.description = e.description ?? ''
    f.series = e.series?.name ?? ''
    f.position = e.series?.position ?? ''
    setForm(f)
    setEditing(true)
  }
  const save = () =>
    action.run(async () => {
      const body: Record<string, unknown> = {}
      for (const k of TEXT_FIELDS) body[k] = form[k]?.trim() || null
      for (const k of LIST_FIELDS) body[k] = form[k] ? splitNames(form[k]) : null
      body.description = form.description?.trim() || null
      body.series = form.series?.trim() ? { name: form.series.trim(), position: form.position?.trim() || undefined } : null
      const r = await api<{ writeJobId: string | null }>(`/works/${workId}/metadata`, 'PATCH', body)
      setEditing(false)
      meta.reload()
      setVersion((n) => n + 1)
      onChange()
      return r.writeJobId ? tr('meta.savedWriting') : tr('meta.saved')
    })
  const find = () =>
    action.run(async () => {
      setCandidates(null)
      const body = query.trim() ? (/^[\dXx-]{10,17}$/.test(query.trim()) ? { isbn: query.trim(), title: '' } : { title: query.trim() }) : {}
      const r = await api<{ candidates: Candidate[]; errors: { provider: string; error: string }[] }>(`/works/${workId}/metadata/search`, 'POST', body)
      setCandidates(r.candidates)
      setErrors(r.errors)
    })

  return (
    <div>
      {!editing ? (
        <dl className="meta-list">
          {(['title', 'subtitle', 'authors', 'narrators', 'publisher', 'publishedDate', 'language', 'isbn', 'asin', 'ddc', 'lcc'] as const).map((k) => {
            const v = e[k]
            const text = Array.isArray(v) ? v.join(', ') : v
            if (!text) return null
            return (
              <div key={k}>
                <dt>{tr(`meta.field.${k}` as TrackerKey)}</dt>
                <dd>
                  {text} <span className="muted">{sourceLabel(e.sources[k])}</span>
                </dd>
              </div>
            )
          })}
          {e.series && (
            <div>
              <dt>{tr('meta.field.series')}</dt>
              <dd>
                {e.series.name}
                {e.series.position ? ` #${e.series.position}` : ''} <span className="muted">{sourceLabel(e.sources.series)}</span>
              </dd>
            </div>
          )}
        </dl>
      ) : (
        <form
          className="tools-form"
          onSubmit={(ev) => {
            ev.preventDefault()
            void save()
          }}
        >
          {[...TEXT_FIELDS, ...LIST_FIELDS, 'series', 'position'].map((k) => (
            <label key={k}>
              {tr(`meta.field.${k}` as TrackerKey)} <input value={form[k] ?? ''} onChange={(ev) => setForm({ ...form, [k]: ev.target.value })} />
            </label>
          ))}
          <label>
            {tr('meta.field.description')} <textarea rows={5} value={form.description ?? ''} onChange={(ev) => setForm({ ...form, description: ev.target.value })} />
          </label>
          <div className="row">
            <button type="submit" className="primary" disabled={action.busy}>
              {tr('meta.save')}
            </button>
            <button type="button" onClick={() => setEditing(false)}>
              {tr('meta.cancel')}
            </button>
          </div>
        </form>
      )}
      {!editing && (
        <div className="row">
          <button onClick={startEdit}>{tr('meta.edit')}</button>
          <input aria-label={tr('meta.find')} placeholder={e.title} value={query} onChange={(ev) => setQuery(ev.target.value)} />
          <button disabled={action.busy} onClick={() => void find()}>
            {action.busy && candidates === null ? tr('meta.searching') : tr('meta.find')}
          </button>
          <button
            disabled={action.busy}
            onClick={() =>
              action.run(async () => {
                await api(`/works/${workId}/metadata/write`, 'POST')
                return tr('meta.writeQueued')
              })
            }
          >
            {tr('meta.write')}
          </button>
        </div>
      )}
      <Notice message={action.message} />
      {errors.map((x) => (
        <p key={x.provider} className="tools-error">
          {tr('meta.errors', { provider: x.provider, error: x.error })}
        </p>
      ))}
      {candidates && !candidates.length && <p>{tr('meta.noMatches')}</p>}
      {candidates && candidates.length > 0 && (
        <ul className="tools-list tracker-list">
          {candidates.slice(0, 15).map((c, i) => (
            <li key={`${c.provider}-${i}`}>
              <div className="row">
                {c.coverUrl && <img src={c.coverUrl} alt="" width={48} loading="lazy" referrerPolicy="no-referrer" />}
                <div>
                  <strong>{c.title}</strong>
                  {c.subtitle ? `: ${c.subtitle}` : ''}
                  <p className="muted">
                    {[c.authors?.join(', '), c.narrators?.length ? c.narrators.join(', ') : '', c.series?.[0] ? `${c.series[0].name}${c.series[0].position ? ` #${c.series[0].position}` : ''}` : '', c.publishedDate, c.publisher]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  <p className="muted">
                    {c.provider.replace(/^builtin\./, '')} · {tr('meta.confidence', { percent: Math.round((c.confidence ?? 0) * 100) })}
                  </p>
                </div>
              </div>
              <button
                disabled={action.busy}
                onClick={() =>
                  action.run(async () => {
                    await api(`/works/${workId}/metadata/apply`, 'POST', { candidate: c })
                    setCandidates(null)
                    meta.reload()
                    setVersion((n) => n + 1)
                    onChange()
                    return tr('meta.applied', { provider: c.provider.replace(/^builtin\./, '') })
                  })
                }
              >
                {tr('meta.use')}
              </button>
            </li>
          ))}
        </ul>
      )}
      {!editing && (
        <ChangeList
          workId={workId}
          version={version}
          onUndone={() => {
            meta.reload()
            onChange()
          }}
        />
      )}
    </div>
  )
}
