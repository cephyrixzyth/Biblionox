import { confirmRemove } from '../components/ask'
import { useState, type FormEvent } from 'react'
import { api } from '../tools/api'
import { Notice, Section, useAction, useLoad } from '../tools/ui'
import { tr, when } from './strings'

interface Features {
  kinds: string[]
  pull?: boolean
  push?: boolean
  ratings?: boolean
  highlights?: boolean
}
interface SettingsSchema {
  properties: Record<string, { type: string; title?: string; secret?: boolean; default?: unknown }>
  required?: string[]
}
interface TrackerType {
  pluginId: string
  name: string
  description: string
  homepage: string | null
  features: Features
  settings: SettingsSchema
}
interface Options {
  push: boolean
  pull: boolean
  ratings: boolean
  highlights: boolean
}
interface Account {
  id: string
  pluginId: string
  service: string
  name: string | null
  status: 'linked' | 'linking' | 'sign-in'
  features: Features
  options: Options
  settings: Record<string, unknown>
  lastSyncAt: string | null
  lastResult: { pushed: number; applied: number; linked: number; unmatched: number; highlights: number; errors: { title: string; error: string }[] } | null
  lastError: string | null
  links: { linked: number; unmatched: number }
}
interface Step {
  kind: 'external-url' | 'activation-code' | 'done'
  url?: string
  message?: string
}
interface Match {
  remoteId: string
  title: string
  authors?: string[]
  year?: string
  url?: string
  confidence?: number
}
interface Link {
  id: string
  title: string | null
  status: string
  candidates: Match[]
}

/** Linking reading trackers and highlight services, and importing history from other apps. */
export function TrackersPage() {
  const types = useLoad(() => api<{ types: TrackerType[] }>('/trackers/types'))
  const accounts = useLoad(() => api<{ accounts: Account[] }>('/trackers/accounts'))
  const [pending, setPending] = useState<{ account: Account; step: Step } | null>(null)
  return (
    <div className="tools-page">
      <Section title={tr('accounts.title')}>
        <p className="muted">{tr('accounts.help')}</p>
        {accounts.error && <p className="tools-error">{accounts.error}</p>}
        {accounts.data && !accounts.data.accounts.length && <p>{tr('accounts.empty')}</p>}
        <ul className="tools-list tracker-list">
          {accounts.data?.accounts.map((a) => (
            <AccountRow key={a.id} account={a} onChange={accounts.reload} onRelink={(step) => setPending({ account: a, step })} />
          ))}
        </ul>
      </Section>
      {pending && pending.step.kind !== 'done' && (
        <FinishLink
          account={pending.account}
          step={pending.step}
          onDone={() => {
            setPending(null)
            accounts.reload()
          }}
        />
      )}
      {types.data && (
        <LinkForm
          types={types.data.types}
          onStarted={(account, step) => {
            if (step.kind !== 'done') setPending({ account, step })
            accounts.reload()
          }}
        />
      )}
      <ImportHistory />
      <Pending />
    </div>
  )
}

function AccountRow({ account: a, onChange, onRelink }: { account: Account; onChange: () => void; onRelink: (step: Step) => void }) {
  const action = useAction()
  const [showLinks, setShowLinks] = useState(false)
  const label = `${a.service}${a.name ? ` (${a.name})` : ''}`
  const setOption = (k: keyof Options, v: boolean) =>
    action.run(async () => {
      await api(`/trackers/accounts/${a.id}`, 'PATCH', { options: { [k]: v } })
      onChange()
    })
  return (
    <li>
      <div>
        <strong>{label}</strong> <span className="muted">{tr(`accounts.status.${a.status}`)}</span>
        <p className="muted">{a.lastSyncAt ? tr('accounts.lastSync', { when: when(a.lastSyncAt) }) : tr('accounts.neverSynced')}</p>
        {a.lastResult && <p className="muted">{tr('accounts.result', a.lastResult as unknown as Record<string, number>)}</p>}
        {a.lastError && <p className="tools-error">{a.lastError}</p>}
        {(a.lastResult?.errors ?? []).slice(0, 5).map((e) => (
          <p key={e.title} className="tools-error">
            {e.title}: {e.error}
          </p>
        ))}
        <div className="row">
          {(['push', 'pull', 'ratings', 'highlights'] as const)
            .filter((k) => a.features[k])
            .map((k) => (
              <label key={k} className="check">
                <input type="checkbox" checked={a.options[k]} disabled={action.busy} onChange={(e) => void setOption(k, e.target.checked)} /> {tr(`accounts.option.${k}`)}
              </label>
            ))}
        </div>
        {a.links.unmatched > 0 && (
          <button className="tools-link" onClick={() => setShowLinks(!showLinks)}>
            {tr('accounts.unmatched', { count: a.links.unmatched })}
          </button>
        )}
        {showLinks && <Unmatched account={a} onChange={onChange} />}
      </div>
      <div className="row">
        {a.status === 'linked' && (
          <>
            <button
              disabled={action.busy}
              onClick={() =>
                action.run(async () => {
                  await api(`/trackers/accounts/${a.id}/sync`, 'POST', {})
                  setTimeout(onChange, 4000)
                  return tr('accounts.syncQueued', { name: a.service })
                })
              }
            >
              {tr('accounts.sync')}
            </button>
            <button
              disabled={action.busy}
              onClick={() =>
                action.run(async () => {
                  await api(`/trackers/accounts/${a.id}/sync`, 'POST', { full: true })
                  setTimeout(onChange, 6000)
                  return tr('accounts.syncQueued', { name: a.service })
                })
              }
            >
              {tr('accounts.syncFull')}
            </button>
            <button
              disabled={action.busy}
              onClick={() =>
                action.run(async () => {
                  await api(`/trackers/accounts/${a.id}/test`, 'POST')
                  return tr('accounts.testOk', { name: label })
                })
              }
            >
              {tr('accounts.test')}
            </button>
          </>
        )}
        {a.status !== 'linked' && (
          <button
            disabled={action.busy}
            onClick={() =>
              action.run(async () => {
                const r = await api<{ step: Step }>(`/trackers/accounts/${a.id}/relink`, 'POST', {})
                if (r.step.kind !== 'done') onRelink(r.step)
                onChange()
              })
            }
          >
            {tr('accounts.relink')}
          </button>
        )}
        <button
          className="danger"
          disabled={action.busy}
          onClick={async () => {
            if (!(await confirmRemove(tr('accounts.removeConfirm', { name: label }), tr('accounts.remove')))) return
            void action.run(async () => {
              await api(`/trackers/accounts/${a.id}`, 'DELETE')
              onChange()
            })
          }}
        >
          {tr('accounts.remove')}
        </button>
      </div>
      <Notice message={action.message} />
    </li>
  )
}

function Unmatched({ account, onChange }: { account: Account; onChange: () => void }) {
  const links = useLoad(() => api<{ links: Link[] }>(`/trackers/accounts/${account.id}/links?status=unmatched`), [account.id])
  const action = useAction()
  return (
    <div className="tools-section">
      <h3>{tr('links.title', { service: account.service })}</h3>
      <ul className="tools-list tracker-list">
        {links.data?.links.map((l) => (
          <UnmatchedRow
            key={l.id}
            link={l}
            onPick={(remoteId, ignore) =>
              action.run(async () => {
                await api(`/trackers/accounts/${account.id}/links/${l.id}`, 'PUT', ignore ? { ignore: true } : { remoteId })
                links.reload()
                onChange()
              })
            }
            search={(title) => api<Link>(`/trackers/accounts/${account.id}/links/${l.id}/search`, 'POST', { title })}
          />
        ))}
      </ul>
      <Notice message={action.message} />
    </div>
  )
}

function UnmatchedRow({ link, onPick, search }: { link: Link; onPick: (remoteId: string | null, ignore?: boolean) => void; search: (title: string) => Promise<Link> }) {
  const [candidates, setCandidates] = useState(link.candidates)
  const [title, setTitle] = useState(link.title ?? '')
  const [error, setError] = useState<string | null>(null)
  return (
    <li>
      <div>
        <strong>{link.title}</strong>
        {!candidates.length && <p className="muted">{tr('links.none')}</p>}
        <ul>
          {candidates.map((c) => (
            <li key={c.remoteId}>
              {c.url ? (
                <a href={c.url} target="_blank" rel="noreferrer">
                  {c.title}
                </a>
              ) : (
                c.title
              )}
              {c.authors?.length ? ` · ${c.authors.join(', ')}` : ''}
              {c.year ? ` · ${c.year}` : ''}{' '}
              <button className="tools-link" onClick={() => onPick(c.remoteId)}>
                {tr('links.pick')}
              </button>
            </li>
          ))}
        </ul>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault()
            setError(null)
            search(title).then((l) => setCandidates(l.candidates), (err: Error) => setError(err.message))
          }}
        >
          <label>
            {tr('links.searchAgain')} <input value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <button type="submit">{tr('links.search')}</button>
          <button type="button" className="tools-link" onClick={() => onPick(null, true)}>
            {tr('links.ignore')}
          </button>
        </form>
        {error && <p className="tools-error">{error}</p>}
      </div>
    </li>
  )
}

function LinkForm({ types, onStarted }: { types: TrackerType[]; onStarted: (a: Account, s: Step) => void }) {
  const [pluginId, setPluginId] = useState(types[0]?.pluginId ?? '')
  const [settings, setSettings] = useState<Record<string, string>>({})
  const action = useAction()
  const type = types.find((t) => t.pluginId === pluginId)
  if (!types.length) return null
  const submit = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      const r = await api<{ account: Account; step: Step }>('/trackers/accounts', 'POST', { pluginId, settings })
      setSettings({})
      onStarted(r.account, r.step)
      return r.step.kind === 'done' ? tr('link.done', { name: r.account.service }) : undefined
    })
  }
  return (
    <Section title={tr('link.title')}>
      <form className="tools-form" onSubmit={submit}>
        <label>
          {tr('link.service')}{' '}
          <select
            value={pluginId}
            onChange={(e) => {
              setPluginId(e.target.value)
              setSettings({})
            }}
          >
            {types.map((t) => (
              <option key={t.pluginId} value={t.pluginId}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        {type && <p className="muted">{type.description}</p>}
        {Object.entries(type?.settings.properties ?? {}).map(([k, p]) => (
          <label key={k}>
            {p.title ?? k}{' '}
            <input type={p.secret ? 'password' : 'text'} autoComplete="off" required={type?.settings.required?.includes(k)} value={settings[k] ?? ''} onChange={(e) => setSettings({ ...settings, [k]: e.target.value })} />
          </label>
        ))}
        <button type="submit" className="primary" disabled={action.busy}>
          {tr('link.start')}
        </button>
      </form>
      <Notice message={action.message} />
    </Section>
  )
}

function FinishLink({ account, step, onDone }: { account: Account; step: Step; onDone: () => void }) {
  const [pasted, setPasted] = useState('')
  const action = useAction()
  return (
    <Section title={account.service}>
      {step.message && <p>{step.message}</p>}
      {step.url && (
        <p>
          <a className="button" href={step.url} target="_blank" rel="noreferrer">
            {tr('link.open')}
          </a>
        </p>
      )}
      <form
        className="tools-form"
        onSubmit={(e) => {
          e.preventDefault()
          void action.run(async () => {
            const r = await api<{ account: Account; step: Step }>(`/trackers/accounts/${account.id}/finish`, 'POST', { pastedUrl: pasted.trim() })
            // A service that wants another step says what; only a finished link is called done.
            if (r.step.kind !== 'done') return r.step.message
            onDone()
            return tr('link.done', { name: r.account.service })
          })
        }}
      >
        <label>
          {tr('link.paste')} <input value={pasted} onChange={(e) => setPasted(e.target.value)} required autoComplete="off" />
        </label>
        <button type="submit" className="primary" disabled={action.busy}>
          {tr('link.finish')}
        </button>
      </form>
      <Notice message={action.message} />
    </Section>
  )
}

function ImportHistory() {
  const [file, setFile] = useState<File | null>(null)
  const [overwrite, setOverwrite] = useState(false)
  const [shelves, setShelves] = useState<string[]>([])
  const action = useAction()
  return (
    <Section title={tr('import.title')}>
      <p className="muted">{tr('import.help')}</p>
      <form
        className="tools-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (!file) return
          void action.run(async () => {
            const csv = await file.text()
            const r = await api<{ format: string; books: number; matched: number; pending: number; shelves: string[] }>('/history/import', 'POST', { csv, overwrite })
            setShelves(r.shelves)
            return tr('import.done', { books: r.books, format: r.format === 'goodreads' ? 'Goodreads' : 'StoryGraph', matched: r.matched, pending: r.pending })
          })
        }}
      >
        <label>
          {tr('import.file')} <input type="file" accept=".csv,text/csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>
        <label className="check">
          <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} /> {tr('import.overwrite')}
        </label>
        <button type="submit" className="primary" disabled={!file || action.busy}>
          {tr('import.go')}
        </button>
      </form>
      <Notice message={action.message} />
      {shelves.length > 0 && <p className="muted">{tr('import.shelves', { names: shelves.join(', ') })}</p>}
    </Section>
  )
}

function Pending() {
  const list = useLoad(() => api<{ pending: { id: string; title: string; author: string | null; source: string }[] }>('/history/pending'))
  const action = useAction()
  return (
    <Section title={tr('pending.title')}>
      <p className="muted">{tr('pending.help')}</p>
      <button
        disabled={action.busy}
        onClick={() =>
          action.run(async () => {
            const r = await api<{ applied: number }>('/history/pending/apply', 'POST')
            list.reload()
            return tr('pending.applied', { count: r.applied })
          })
        }
      >
        {tr('pending.check')}
      </button>
      <Notice message={action.message} />
      {list.data && !list.data.pending.length && <p>{tr('pending.empty')}</p>}
      <ul className="tools-list tracker-list">
        {list.data?.pending.slice(0, 500).map((p) => (
          <li key={p.id}>
            <span>
              {p.title}
              {p.author ? <span className="muted"> · {p.author}</span> : null}
            </span>
            <button
              className="tools-link"
              onClick={() =>
                action.run(async () => {
                  await api(`/history/pending/${p.id}`, 'DELETE')
                  list.reload()
                })
              }
            >
              {tr('pending.remove')}
            </button>
          </li>
        ))}
      </ul>
    </Section>
  )
}
