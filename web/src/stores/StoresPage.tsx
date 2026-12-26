import { confirmRemove } from '../components/ask'
import { useEffect, useState } from 'react'
import { href } from '../router'
import { storedUser } from '../session'
import { api } from '../tools/api'
import { Notice, RequireSignIn, Section, useAction, useLoad } from '../tools/ui'
import { st, storeLabel, when, type StoreKey } from './strings'

interface StoreType {
  pluginId: string
  name: string
  description: string
  enabled: boolean
}

interface Overview {
  enabled: boolean
  acknowledged: { at: string } | null
  notice: string[]
  types: StoreType[]
  settings: { dailyCap: number; audioFormat: 'm4b' | 'mp3'; quality: 'high' | 'normal'; companionPdf: boolean }
}

interface Check {
  name: string
  ok: boolean | null
  detail: string
}

interface Account {
  id: string
  pluginId: string
  store: string
  name: string
  region: string | null
  status: 'linking' | 'linked' | 'sign-in'
  scan: boolean
  autoDownload: boolean
  pausedUntil: string | null
  lastSyncAt: string | null
  lastCheck: Check[] | null
  lastError: string | null
  titles: Record<string, number>
}

interface Step {
  kind: 'external-url' | 'activation-code' | 'done'
  url: string | null
  code: string | null
  message: string | null
  pollAfter: number | null
}

interface Title {
  id: string
  accountId: string
  kind: 'ebook' | 'audiobook' | 'podcast'
  title: string
  authors: string[]
  narrators: string[]
  coverUrl: string | null
  downloadable: boolean
  unavailableReason: string | null
  status: string
  progress: number
  error: string | null
  retryAfter: string | null
  workId: string | null
  purchasedAt: string | null
}

const BUSY = ['queued', 'downloading', 'unlocking', 'filing']
const STATUSES = ['new', 'queued', 'downloading', 'imported', 'failed', 'unavailable', 'excluded']

/** Shows a link step until it is done: a pasted address, or a code that is polled for. */
function LinkStep({ account, step, onDone, onCancel }: { account: { id: string; name: string }; step: Step; onDone: (name: string) => void; onCancel: () => void }) {
  const [current, setCurrent] = useState(step)
  const [pasted, setPasted] = useState('')
  const action = useAction()

  const finish = (body: Record<string, unknown>) =>
    action.run(async () => {
      const r = await api<{ account: { name: string }; step: Step }>(`/stores/accounts/${account.id}/link`, 'POST', body)
      if (r.step.kind === 'done') onDone(r.account.name)
      else setCurrent(r.step)
    })

  useEffect(() => {
    if (current.kind !== 'activation-code') return
    let live = true
    const timer = setTimeout(
      () => {
        void api<{ account: { name: string }; step: Step }>(`/stores/accounts/${account.id}/link`, 'POST', { poll: true }).then(
          (r) => live && (r.step.kind === 'done' ? onDone(r.account.name) : setCurrent({ ...r.step })),
          // One failed check (the connection dropped) is shown, and the next check still happens.
          (e: Error) => live && (action.setMessage({ text: e.message, error: true }), setCurrent({ ...current }))
        )
      },
      (current.pollAfter ?? 5) * 1000
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [current])

  return (
    <div className="tools-card" aria-live="polite">
      {current.message && <p>{current.message}</p>}
      {current.kind === 'external-url' && current.url && (
        <>
          <p>
            <a href={current.url} target="_blank" rel="noreferrer noopener">
              {st('link.open')}
            </a>
          </p>
          <label>
            {st('link.paste')}
            <input value={pasted} onChange={(e) => setPasted(e.target.value)} placeholder="https://" autoComplete="off" />
          </label>
          <div className="tools-actions">
            {typeof navigator !== 'undefined' && navigator.clipboard?.readText && (
              <button
                disabled={action.busy}
                onClick={async () => {
                  try {
                    const text = await navigator.clipboard.readText()
                    setPasted(text)
                    finish({ pastedUrl: text })
                  } catch {
                    action.setMessage({ text: st('link.paste'), error: true })
                  }
                }}
              >
                {st('link.pasteAndFinish')}
              </button>
            )}
            <button className="tools-primary" disabled={action.busy || !pasted.trim()} onClick={() => finish({ pastedUrl: pasted })}>
              {st('link.finish')}
            </button>
            <button onClick={onCancel}>{st('link.cancel')}</button>
          </div>
        </>
      )}
      {current.kind === 'activation-code' && (
        <>
          <p>
            {st('link.code')}: <strong style={{ fontSize: '1.6em', letterSpacing: '0.1em' }}>{current.code}</strong>
          </p>
          {current.url && (
            <p>
              <a href={current.url} target="_blank" rel="noreferrer noopener">
                {st('link.openActivation', { url: current.url.replace(/^https?:\/\//, '') })}
              </a>
            </p>
          )}
          <p className="tools-muted">{st('link.waiting')}</p>
          <div className="tools-actions">
            <button onClick={onCancel}>{st('link.cancel')}</button>
          </div>
        </>
      )}
      <Notice message={action.message} />
    </div>
  )
}

function LinkForm({ types, onLinked }: { types: StoreType[]; onLinked: (message: string) => void }) {
  const usable = types.filter((t) => t.enabled)
  const [pluginId, setPluginId] = useState(usable[0]?.pluginId ?? '')
  const [regions, setRegions] = useState<{ code: string; name: string }[]>([])
  const [region, setRegion] = useState('')
  const [name, setName] = useState('')
  const [pending, setPending] = useState<{ account: { id: string; name: string }; step: Step } | null>(null)
  const action = useAction()

  useEffect(() => {
    if (!pluginId) return
    api<{ regions: { code: string; name: string }[] }>(`/stores/types/${pluginId}/regions`).then(
      (r) => {
        setRegions(r.regions)
        setRegion(r.regions[0]?.code ?? '')
      },
      () => setRegions([])
    )
  }, [pluginId])

  if (pending)
    return (
      <LinkStep
        account={pending.account}
        step={pending.step}
        onDone={(n) => {
          setPending(null)
          onLinked(st('link.done', { name: n }))
        }}
        onCancel={() => {
          // The list is read again once the account is gone, or it would still show it.
          void api(`/stores/accounts/${pending.account.id}`, 'DELETE')
            .catch(() => undefined)
            .then(() => {
              setPending(null)
              onLinked('')
            })
        }}
      />
    )

  return (
    <div className="tools-card">
      <div className="tools-grid">
        <label>
          <span id="link-store">{st('link.store')}</span>
          <select aria-labelledby="link-store" value={pluginId} onChange={(e) => setPluginId(e.target.value)}>
            {usable.map((t) => (
              <option key={t.pluginId} value={t.pluginId}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        {regions.length > 0 && (
          <label>
            <span id="link-region">{st('link.region')}</span>
            <select aria-labelledby="link-region" value={region} onChange={(e) => setRegion(e.target.value)}>
              {regions.map((r) => (
                <option key={r.code} value={r.code}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          {st('link.name')}
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
      </div>
      <p className="tools-muted">{usable.find((t) => t.pluginId === pluginId)?.description}</p>
      <div className="tools-actions">
        <button
          className="tools-primary"
          disabled={action.busy || !pluginId}
          onClick={() =>
            action.run(async () => {
              const r = await api<{ account: { id: string; name: string }; step: Step }>('/stores/accounts', 'POST', { pluginId, region: region || undefined, name: name || undefined })
              setPending(r)
            })
          }
        >
          {st('link.start')}
        </button>
      </div>
      <Notice message={action.message} />
    </div>
  )
}

function AccountCard({ account, reload, onMessage }: { account: Account; reload: () => void; onMessage: (text: string, error?: boolean) => void }) {
  const [relinking, setRelinking] = useState<Step | null>(null)
  const action = useAction()
  const total = Object.values(account.titles).reduce((a, b) => a + b, 0)
  const fresh = account.titles.new ?? 0
  const put = (patch: Partial<Account>) => action.run(async () => void (await api(`/stores/accounts/${account.id}`, 'PUT', patch), reload()))
  return (
    <li className={account.status === 'sign-in' ? 'tools-warning' : undefined}>
      <div className="tools-item">
        <div>
          <strong>{account.name}</strong> · {storeLabel(account.store)}
          {account.region ? ` (${account.region.toUpperCase()})` : ''}
          <div className="tools-muted">
            {st(`accounts.status.${account.status}` as StoreKey)} · {account.lastSyncAt ? st('accounts.lastSync', { when: when(account.lastSyncAt) }) : st('accounts.neverSynced')}
          </div>
          <div className="tools-muted">{st('accounts.counts', { total, imported: account.titles.imported ?? 0, new: fresh })}</div>
          {account.pausedUntil && <div>{st('accounts.paused', { when: when(account.pausedUntil) })}</div>}
          {account.lastError && <div className="tools-muted">{account.lastError}</div>}
          {account.lastCheck?.some((c) => c.ok === false) && (
            <ul>
              {account.lastCheck.map((c) => (
                <li key={c.name}>
                  {c.ok === false ? '✗' : '✓'} {c.detail}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="tools-actions">
          {account.status === 'linked' && (
            <button disabled={action.busy} onClick={() => action.run(async () => void (await api(`/stores/accounts/${account.id}/sync`, 'POST', {}), onMessage(st('accounts.syncQueued', { name: account.name }))))}>
              {st('accounts.sync')}
            </button>
          )}
          {account.status === 'linked' && fresh > 0 && (
            <button
              disabled={action.busy}
              onClick={() =>
                action.run(async () => {
                  const r = await api<{ queued: string[] }>('/stores/titles/download', 'POST', { accountId: account.id, all: true })
                  onMessage(st('titles.queuedCount', { count: r.queued.length }))
                  reload()
                })
              }
            >
              {st('accounts.downloadAll', { count: fresh })}
            </button>
          )}
          <button
            disabled={action.busy}
            onClick={() =>
              action.run(async () => {
                const r = await api<{ checks: Check[] }>(`/stores/accounts/${account.id}/check`, 'POST', {})
                reload()
                return r.checks.every((c) => c.ok !== false) ? st('accounts.checkOk') : r.checks.filter((c) => c.ok === false).map((c) => c.detail).join(' ')
              })
            }
          >
            {st('accounts.check')}
          </button>
          {account.status !== 'linked' && (
            <button disabled={action.busy} onClick={() => action.run(async () => setRelinking((await api<{ step: Step }>(`/stores/accounts/${account.id}/relink`, 'POST', {})).step))}>
              {st('accounts.relink')}
            </button>
          )}
          <button
            disabled={action.busy}
            onClick={async () => {
              if (!(await confirmRemove(st('accounts.removeConfirm', { name: account.name }), st('accounts.remove')))) return
              action.run(async () => {
                const r = await api<{ warning: string | null }>(`/stores/accounts/${account.id}`, 'DELETE')
                onMessage(r.warning ?? st('accounts.removed', { name: account.name }), !!r.warning)
                reload()
              })
            }}
          >
            {st('accounts.remove')}
          </button>
        </div>
      </div>
      <div className="tools-row">
        <label className="tools-check">
          <input type="checkbox" checked={account.autoDownload} onChange={(e) => put({ autoDownload: e.target.checked })} />
          {st('accounts.autoDownload')}
        </label>
        <label className="tools-check">
          <input type="checkbox" checked={account.scan} onChange={(e) => put({ scan: e.target.checked })} />
          {st('accounts.scan')}
        </label>
      </div>
      {relinking && (
        <LinkStep
          account={account}
          step={relinking}
          onDone={() => {
            setRelinking(null)
            reload()
          }}
          onCancel={() => setRelinking(null)}
        />
      )}
      <Notice message={action.message} />
    </li>
  )
}

function Titles({ accounts }: { accounts: Account[] }) {
  const [accountId, setAccountId] = useState('')
  const [status, setStatus] = useState('')
  const [q, setQ] = useState('')
  const query = new URLSearchParams({ ...(accountId ? { accountId } : {}), ...(status ? { status } : {}), ...(q ? { q } : {}), limit: '200' })
  const { data, error, reload } = useLoad(() => api<{ titles: Title[]; total: number }>(`/stores/titles?${query}`), [accountId, status, q])
  const action = useAction()
  const busy = (data?.titles ?? []).some((t) => BUSY.includes(t.status))

  useEffect(() => {
    if (!busy) return
    const timer = setInterval(reload, 4000)
    return () => clearInterval(timer)
  }, [busy])

  const download = (ids: string[]) =>
    action.run(async () => {
      const r = await api<{ queued: string[] }>('/stores/titles/download', 'POST', { ids })
      reload()
      return st('titles.queuedCount', { count: r.queued.length })
    })

  return (
    <>
      <div className="tools-row">
        {accounts.length > 1 && (
          <label>
            {st('accounts.title')}
            <select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              <option value="">{st('titles.all')}</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          {st('titles.title')}
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">{st('titles.all')}</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {st(`status.${s}` as StoreKey)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {st('titles.search')}
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
      </div>
      {error && <p role="alert">{error}</p>}
      <Notice message={action.message} />
      {data && !data.titles.length && <p>{st('titles.empty')}</p>}
      <ul className="tools-list">
        {(data?.titles ?? []).map((t) => (
          <li key={t.id} className={t.status === 'failed' ? 'tools-error' : undefined}>
            <div className="tools-item">
              <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                {t.coverUrl && <img src={t.coverUrl} alt="" width={48} height={48} style={{ objectFit: 'cover', borderRadius: 4 }} loading="lazy" referrerPolicy="no-referrer" />}
                <div>
                  <strong>{t.title}</strong>
                  {t.authors.length > 0 && <span className="tools-muted"> {st('titles.by', { names: t.authors.join(', ') })}</span>}
                  <div className="tools-muted">
                    {st(`kind.${t.kind}` as StoreKey)} · {st(`status.${t.status}` as StoreKey)}
                    {t.status === 'downloading' ? ` ${Math.round(t.progress * 100)}%` : ''}
                    {t.retryAfter && t.status === 'queued' ? ` · ${st('titles.retryAfter', { when: when(t.retryAfter) })}` : ''}
                  </div>
                  {t.status === 'unavailable' && t.unavailableReason && <div className="tools-muted">{t.unavailableReason}</div>}
                  {t.error && t.status !== 'imported' && <div>{t.error}</div>}
                </div>
              </div>
              <div className="tools-actions">
                {['new', 'failed'].includes(t.status) && t.downloadable && (
                  <button disabled={action.busy} onClick={() => download([t.id])}>
                    {st(t.status === 'failed' ? 'titles.retry' : 'titles.download')}
                  </button>
                )}
                {t.status === 'imported' && t.workId && (
                  <a className="button" href={href.work(t.workId)}>
                    {st('titles.open')}
                  </a>
                )}
                {t.status === 'imported' && (
                  <button disabled={action.busy} onClick={() => download([t.id])}>
                    {st('titles.redownload')}
                  </button>
                )}
                {!BUSY.includes(t.status) && (
                  <button
                    className="tools-link"
                    disabled={action.busy}
                    onClick={() => action.run(async () => void (await api(`/stores/titles/${t.id}/exclude`, 'POST', { excluded: t.status !== 'excluded' }), reload()))}
                  >
                    {st(t.status === 'excluded' ? 'titles.include' : 'titles.exclude')}
                  </button>
                )}
              </div>
            </div>
          </li>
        ))}
      </ul>
    </>
  )
}

function SettingsForm({ initial }: { initial: Overview['settings'] }) {
  const [form, setForm] = useState(initial)
  const action = useAction()
  return (
    <div className="tools-card">
      <div className="tools-grid">
        <label>
          {st('settings.dailyCap')}
          <input type="number" min={1} max={500} value={form.dailyCap} onChange={(e) => setForm({ ...form, dailyCap: Number(e.target.value) })} />
        </label>
        <label>
          {st('settings.audioFormat')}
          <select value={form.audioFormat} onChange={(e) => setForm({ ...form, audioFormat: e.target.value as 'm4b' | 'mp3' })}>
            <option value="m4b">{st('settings.m4b')}</option>
            <option value="mp3">{st('settings.mp3')}</option>
          </select>
        </label>
        <label>
          {st('settings.quality')}
          <select value={form.quality} onChange={(e) => setForm({ ...form, quality: e.target.value as 'high' | 'normal' })}>
            <option value="high">{st('settings.high')}</option>
            <option value="normal">{st('settings.normal')}</option>
          </select>
        </label>
        <label className="tools-check">
          <input type="checkbox" checked={form.companionPdf} onChange={(e) => setForm({ ...form, companionPdf: e.target.checked })} />
          {st('settings.pdf')}
        </label>
      </div>
      <div className="tools-actions">
        <button className="tools-primary" disabled={action.busy} onClick={() =>
            action.run(async () => {
              await api('/stores/settings', 'PUT', form)
              return st('settings.saved')
            })
          }>
          {st('settings.save')}
        </button>
      </div>
      <Notice message={action.message} />
    </div>
  )
}

export function StoresPage() {
  const isAdmin = storedUser()?.role === 'admin'
  const overview = useLoad(() => api<Overview>('/stores'))
  const ready = !!overview.data?.enabled && !!overview.data.acknowledged
  const accounts = useLoad(() => (ready ? api<{ accounts: Account[] }>('/stores/accounts') : Promise.resolve({ accounts: [] as Account[] })), [ready])
  const [accept, setAccept] = useState(false)
  const [linking, setLinking] = useState(false)
  const action = useAction()
  const o = overview.data

  return (
    <RequireSignIn>
      {overview.error && <p role="alert">{overview.error}</p>}
      {o && !o.enabled && (
        <div className="tools-card">
          <p>
            <strong>{st('off.title')}</strong>
          </p>
          <p className="tools-muted">{st('off.help')}</p>
        </div>
      )}
      {o?.enabled && !o.acknowledged && (
        <Section title={st('notice.title')}>
          <ul>
            {o.notice.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
          {isAdmin ? (
            <div className="tools-actions">
              <label className="tools-check">
                <input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} />
                {st('notice.accept')}
              </label>
              <button className="tools-primary" disabled={!accept || action.busy} onClick={() => action.run(async () => void (await api('/stores/acknowledge', 'POST', { accept: true }), overview.reload()))}>
                {st('notice.confirm')}
              </button>
            </div>
          ) : (
            <p>{st('notice.askAdmin')}</p>
          )}
          <Notice message={action.message} />
        </Section>
      )}
      {ready && (
        <>
          <Notice message={action.message} />
          <Section title={st('accounts.title')}>
            {accounts.error && <p role="alert">{accounts.error}</p>}
            {accounts.data && !accounts.data.accounts.length && <p>{st('accounts.empty')}</p>}
            <ul className="tools-list">
              {(accounts.data?.accounts ?? []).map((a) => (
                <AccountCard key={a.id} account={a} reload={accounts.reload} onMessage={(text, error) => action.setMessage({ text, error })} />
              ))}
            </ul>
            {linking ? (
              <LinkForm
                types={o!.types}
                onLinked={(message) => {
                  setLinking(false)
                  if (message) action.setMessage({ text: message })
                  accounts.reload()
                }}
              />
            ) : (
              <button onClick={() => setLinking(true)}>{st('link.title')}</button>
            )}
          </Section>
          {!!accounts.data?.accounts.length && (
            <Section title={st('titles.title')}>
              <Titles accounts={accounts.data.accounts} />
            </Section>
          )}
          {isAdmin && (
            <Section title={st('settings.title')}>
              <SettingsForm initial={o!.settings} />
            </Section>
          )}
        </>
      )}
    </RequireSignIn>
  )
}
