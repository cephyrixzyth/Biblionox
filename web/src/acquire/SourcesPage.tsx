import { useState } from 'react'
import { storedUser } from '../session'
import { api } from '../tools/api'
import { Notice, RequireSignIn, Section, useAction, useLoad } from '../tools/ui'
import { a, FORMATS, when, type AcquireKey, type Format } from './strings'
import './acquire.css'

interface Schema {
  properties: Record<string, { type: 'string' | 'number' | 'boolean'; title?: string; secret?: boolean; default?: unknown }>
  required?: string[]
}

interface ConnType {
  pluginId: string
  name: string
  description?: string
  protocols: string[]
  settings: Schema
}

interface Conn {
  id: string
  name: string
  pluginId: string
  pluginName: string
  protocols: string[]
  settings: Record<string, unknown>
  enabled: boolean
  priority: number
  lastError: string | null
  kinds?: Format[]
  rss?: boolean
  category?: string | null
  remotePath?: string | null
  localPath?: string | null
  removeAfterImport?: boolean
}

type Kind = 'indexers' | 'clients'

function ConnectionForm({ kind, types, existing, onDone }: { kind: Kind; types: ConnType[]; existing?: Conn; onDone: () => void }) {
  const [pluginId, setPluginId] = useState(existing?.pluginId ?? types[0]?.pluginId ?? '')
  const type = types.find((t) => t.pluginId === pluginId)
  const [form, setForm] = useState<Conn>(
    existing ?? { id: '', name: '', pluginId, pluginName: '', protocols: [], settings: {}, enabled: true, priority: 25, lastError: null, kinds: [...FORMATS], rss: true, removeAfterImport: false }
  )
  const action = useAction()
  const set = (patch: Partial<Conn>) => setForm((f) => ({ ...f, ...patch }))
  const setSetting = (k: string, v: unknown) => setForm((f) => ({ ...f, settings: { ...f.settings, [k]: v } }))
  return (
    <form
      className="tools-card"
      onSubmit={(e) => {
        e.preventDefault()
        void action.run(async () => {
          const body = { ...form, pluginId, name: form.name || type?.name }
          await api(`/acquisition/${kind}${existing ? `/${existing.id}` : ''}`, existing ? 'PUT' : 'POST', body)
          onDone()
          return a('sources.saved')
        })
      }}
    >
      <div className="tools-grid">
        {!existing && (
          <label>
            {a('sources.type')}
            <select value={pluginId} onChange={(e) => setPluginId(e.target.value)}>
              {types.map((t) => (
                <option key={t.pluginId} value={t.pluginId}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          {a('sources.name')}
          <input value={form.name} placeholder={type?.name} onChange={(e) => set({ name: e.target.value })} />
        </label>
        {Object.entries(type?.settings.properties ?? {}).map(([k, p]) =>
          p.type === 'boolean' ? (
            <label key={k} className="tools-check">
              <input type="checkbox" checked={!!(form.settings[k] ?? p.default)} onChange={(e) => setSetting(k, e.target.checked)} />
              {p.title ?? k}
            </label>
          ) : (
            <label key={k}>
              {p.title ?? k}
              <input
                type={p.secret ? 'password' : p.type === 'number' ? 'number' : 'text'}
                value={String(form.settings[k] ?? '')}
                placeholder={p.default !== undefined ? String(p.default) : undefined}
                required={type?.settings.required?.includes(k) && !existing}
                autoComplete="off"
                onChange={(e) => setSetting(k, p.type === 'number' ? Number(e.target.value) : e.target.value)}
              />
            </label>
          )
        )}
        <label>
          {a('sources.priority')}
          <input type="number" value={form.priority} onChange={(e) => set({ priority: Number(e.target.value) })} />
        </label>
        {kind === 'indexers' ? (
          <>
            <fieldset className="tools-check">
              <legend className="tools-muted">{a('sources.kinds')}</legend>
              {FORMATS.map((f) => (
                <label key={f} className="tools-check">
                  <input type="checkbox" checked={form.kinds?.includes(f) ?? false} onChange={(e) => set({ kinds: e.target.checked ? [...(form.kinds ?? []), f] : (form.kinds ?? []).filter((x) => x !== f) })} />
                  {a(`format.${f}` as AcquireKey)}
                </label>
              ))}
            </fieldset>
            <label className="tools-check">
              <input type="checkbox" checked={form.rss ?? true} onChange={(e) => set({ rss: e.target.checked })} />
              {a('sources.rss')}
            </label>
          </>
        ) : (
          <>
            <label>
              {a('sources.category')}
              <input value={form.category ?? ''} onChange={(e) => set({ category: e.target.value || null })} />
            </label>
            <label>
              {a('sources.remotePath')}
              <input value={form.remotePath ?? ''} onChange={(e) => set({ remotePath: e.target.value || null })} />
            </label>
            <label>
              {a('sources.localPath')}
              <input value={form.localPath ?? ''} onChange={(e) => set({ localPath: e.target.value || null })} />
            </label>
            <label className="tools-check">
              <input type="checkbox" checked={form.removeAfterImport ?? false} onChange={(e) => set({ removeAfterImport: e.target.checked })} />
              {a('sources.removeAfterImport')}
            </label>
          </>
        )}
        <label className="tools-check">
          <input type="checkbox" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
          {a('sources.enabled')}
        </label>
      </div>
      {type?.description && <p className="tools-help">{type.description}</p>}
      <div className="tools-actions">
        <button className="tools-primary" disabled={action.busy}>
          {a('common.save')}
        </button>
        <button type="button" onClick={onDone}>
          {a('common.cancel')}
        </button>
      </div>
      <Notice message={action.message} />
    </form>
  )
}

function Connections({ kind }: { kind: Kind }) {
  const list = useLoad(() => api<Record<Kind, Conn[]>>(`/acquisition/${kind}`))
  const types = useLoad(() => api<{ types: ConnType[] }>(`/acquisition/${kind}/types`))
  const [editing, setEditing] = useState<Conn | 'new' | null>(null)
  const action = useAction()
  const done = () => {
    setEditing(null)
    list.reload()
  }
  return (
    <Section title={a(kind === 'indexers' ? 'sources.indexers' : 'sources.clients')}>
      {list.error && <p role="alert">{list.error}</p>}
      <Notice message={action.message} />
      <ul className="tools-list">
        {(list.data?.[kind] ?? []).map((c) => (
          <li key={c.id} className={`tools-item${c.lastError ? ' tools-warning' : ''}`}>
            <div>
              <strong>{c.name}</strong>
              <span className="tools-muted">
                {' '}
                · {c.pluginName} · {c.protocols.join(', ')}
                {c.enabled ? '' : ' · off'}
              </span>
              {c.lastError && <div className="tools-muted">{a('sources.failing', { error: c.lastError })}</div>}
            </div>
            <div className="tools-actions">
              <button
                disabled={action.busy}
                onClick={() =>
                  action.run(async () => {
                    const r = await api<{ ok: boolean; message?: string }>(`/acquisition/${kind}/${c.id}/test`, 'POST', {})
                    list.reload()
                    if (!r.ok) throw new Error(r.message ?? 'Test failed')
                    return `${c.name}: ${r.message ?? 'OK'}`
                  })
                }
              >
                {a('common.test')}
              </button>
              <button onClick={() => setEditing(c)}>{a('common.edit')}</button>
              <button disabled={action.busy} onClick={() => action.run(async () => void (await api(`/acquisition/${kind}/${c.id}`, 'DELETE'), list.reload()))}>
                {a('common.remove')}
              </button>
            </div>
          </li>
        ))}
      </ul>
      {editing && types.data ? (
        <ConnectionForm key={editing === 'new' ? 'new' : editing.id} kind={kind} types={types.data.types} existing={editing === 'new' ? undefined : editing} onDone={done} />
      ) : (
        <button onClick={() => setEditing('new')}>{a('common.add')}</button>
      )}
    </Section>
  )
}

function Prowlarr() {
  const [url, setUrl] = useState('')
  const [key, setKey] = useState('')
  const action = useAction()
  return (
    <form
      className="tools-row acquire-prowlarr"
      onSubmit={(e) => {
        e.preventDefault()
        void action.run(async () => {
          const r = await api<{ added: number; updated: number }>('/acquisition/prowlarr-sync', 'POST', { url, apiKey: key })
          return a('sources.prowlarrDone', r)
        })
      }}
    >
      <label>
        {a('sources.prowlarrUrl')}
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://localhost:9696" required />
      </label>
      <label>
        {a('sources.prowlarrKey')}
        <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} required />
      </label>
      <button disabled={action.busy}>{a('sources.prowlarr')}</button>
      <Notice message={action.message} />
    </form>
  )
}

interface Rules {
  formats: string[]
  minSizeMb?: number
  maxSizeMb?: number
  minSeeders?: number
  languages?: string[]
  required?: string[]
  forbidden?: string[]
  minScore?: number
  unabridgedOnly?: boolean
  customFormats?: CustomFormat[]
  delay?: { torrent?: number; usenet?: number; soulseek?: number; direct?: number; bypassScore?: number }
}
interface CustomFormat {
  name: string
  pattern: string
  score: number
  reject?: boolean
}
interface Profile {
  id: string
  name: string
  kind: Format
  rules: Rules
  isDefault: boolean
}

const csv = (v?: string[]) => (v ?? []).join(', ')
const list = (v: string) => v.split(',').map((x) => x.trim()).filter(Boolean)
const num = (v: string) => (v === '' ? undefined : Number(v))

function ProfileForm({ profile, defaults, onDone }: { profile?: Profile; defaults: Record<Format, Rules>; onDone: () => void }) {
  const [kind, setKind] = useState<Format>(profile?.kind ?? 'ebook')
  const [name, setName] = useState(profile?.name ?? '')
  const [isDefault, setDefault] = useState(profile?.isDefault ?? false)
  const [rules, setRules] = useState<Rules>(profile?.rules ?? defaults.ebook)
  const action = useAction()
  const field = (key: keyof Rules, label: AcquireKey, kindOf: 'num' | 'list') => (
    <label>
      {a(label)}
      <input
        value={kindOf === 'list' ? csv(rules[key] as string[]) : String(rules[key] ?? '')}
        onChange={(e) => setRules((r) => ({ ...r, [key]: kindOf === 'list' ? list(e.target.value) : num(e.target.value) }))}
        inputMode={kindOf === 'num' ? 'numeric' : undefined}
      />
    </label>
  )
  return (
    <form
      className="tools-card"
      onSubmit={(e) => {
        e.preventDefault()
        void action.run(async () => {
          await api(`/acquisition/profiles${profile ? `/${profile.id}` : ''}`, profile ? 'PUT' : 'POST', { name, kind, isDefault, rules })
          onDone()
        })
      }}
    >
      <div className="tools-grid">
        <label>
          {a('sources.name')}
          <input value={name} onChange={(e) => setName(e.target.value)} required />
        </label>
        {!profile && (
          <label>
            {a('sources.type')}
            <select
              value={kind}
              onChange={(e) => {
                setKind(e.target.value as Format)
                setRules(defaults[e.target.value as Format])
              }}
            >
              {FORMATS.map((f) => (
                <option key={f} value={f}>
                  {a(`format.${f}` as AcquireKey)}
                </option>
              ))}
            </select>
          </label>
        )}
        {field('formats', 'sources.profileFormats', 'list')}
        {field('minSizeMb', 'sources.profileMinSize', 'num')}
        {field('maxSizeMb', 'sources.profileMaxSize', 'num')}
        {field('minSeeders', 'sources.profileSeeders', 'num')}
        {field('languages', 'sources.profileLanguages', 'list')}
        {field('required', 'sources.profileRequired', 'list')}
        {field('forbidden', 'sources.profileForbidden', 'list')}
        {field('minScore', 'sources.profileMinScore', 'num')}
        {kind === 'audiobook' && (
          <label className="tools-check">
            <input type="checkbox" checked={!!rules.unabridgedOnly} onChange={(e) => setRules((r) => ({ ...r, unabridgedOnly: e.target.checked }))} />
            {a('sources.profileUnabridged')}
          </label>
        )}
        <label className="tools-check">
          <input type="checkbox" checked={isDefault} onChange={(e) => setDefault(e.target.checked)} />
          {a('sources.profileDefault')}
        </label>
      </div>
      <fieldset className="profile-extra">
        <legend>{a('sources.delay')}</legend>
        <p className="tools-muted">{a('sources.delayHelp')}</p>
        <div className="tools-grid">
          {(['torrent', 'usenet', 'bypassScore'] as const).map((k) => (
            <label key={k}>
              {a(`sources.delay.${k}` as AcquireKey)}
              <input
                inputMode="numeric"
                value={String(rules.delay?.[k] ?? '')}
                onChange={(e) => setRules((r) => ({ ...r, delay: { ...r.delay, [k]: num(e.target.value) } }))}
              />
            </label>
          ))}
        </div>
      </fieldset>
      <CustomFormats value={rules.customFormats ?? []} onChange={(customFormats) => setRules((r) => ({ ...r, customFormats }))} />
      <div className="tools-actions">
        <button className="tools-primary" disabled={action.busy}>
          {a('common.save')}
        </button>
        <button type="button" onClick={onDone}>
          {a('common.cancel')}
        </button>
      </div>
      <Notice message={action.message} />
    </form>
  )
}

/** Named patterns that add or take away points, or reject a release outright. */
function CustomFormats({ value, onChange }: { value: CustomFormat[]; onChange: (v: CustomFormat[]) => void }) {
  const set = (i: number, change: Partial<CustomFormat>) => onChange(value.map((f, j) => (j === i ? { ...f, ...change } : f)))
  return (
    <fieldset className="profile-extra">
      <legend>{a('sources.customFormats')}</legend>
      <p className="tools-muted">{a('sources.customFormatsHelp')}</p>
      {value.map((f, i) => (
        <div key={i} className="custom-format">
          <label>
            {a('sources.name')}
            <input value={f.name} onChange={(e) => set(i, { name: e.target.value })} required />
          </label>
          <label>
            {a('sources.cfPattern')}
            <input value={f.pattern} onChange={(e) => set(i, { pattern: e.target.value })} required spellCheck={false} />
          </label>
          <label>
            {a('sources.cfScore')}
            <input inputMode="numeric" value={String(f.score)} disabled={f.reject} onChange={(e) => set(i, { score: Number(e.target.value) || 0 })} />
          </label>
          <label className="tools-check">
            <input type="checkbox" checked={!!f.reject} onChange={(e) => set(i, { reject: e.target.checked || undefined })} />
            {a('sources.cfReject')}
          </label>
          <button type="button" onClick={() => onChange(value.filter((_, j) => j !== i))}>
            {a('sources.cfRemove')}
          </button>
        </div>
      ))}
      <button type="button" onClick={() => onChange([...value, { name: '', pattern: '', score: 10 }])}>
        {a('sources.cfAdd')}
      </button>
    </fieldset>
  )
}

function Profiles() {
  const { data, reload } = useLoad(() => api<{ profiles: Profile[]; defaults: Record<Format, Rules> }>('/acquisition/profiles'))
  const [editing, setEditing] = useState<Profile | 'new' | null>(null)
  const action = useAction()
  return (
    <Section title={a('sources.profiles')}>
      <Notice message={action.message} />
      <ul className="tools-list">
        {(data?.profiles ?? []).map((p) => (
          <li key={p.id} className="tools-item">
            <div>
              <strong>{p.name}</strong>
              <span className="tools-muted">
                {' '}
                · {a(`format.${p.kind}` as AcquireKey)} · {p.rules.formats.join(', ')}
                {p.isDefault ? ` · ${a('sources.profileDefault')}` : ''}
              </span>
            </div>
            <div className="tools-actions">
              <button onClick={() => setEditing(p)}>{a('common.edit')}</button>
              <button disabled={action.busy} onClick={() => action.run(async () => void (await api(`/acquisition/profiles/${p.id}`, 'DELETE'), reload()))}>
                {a('common.remove')}
              </button>
            </div>
          </li>
        ))}
      </ul>
      {editing && data ? (
        <ProfileForm
          key={editing === 'new' ? 'new' : editing.id}
          profile={editing === 'new' ? undefined : editing}
          defaults={data.defaults}
          onDone={() => {
            setEditing(null)
            reload()
          }}
        />
      ) : (
        <button onClick={() => setEditing('new')}>{a('common.add')}</button>
      )}
    </Section>
  )
}

interface Settings {
  mp3ToM4b: boolean
  stallHours?: number
  triesPerWeek?: number
  m4bBitrate: string
  quota: { limit: number; days: number }
  autoApprove: string[]
}

function SettingsForm() {
  const { data } = useLoad(() => api<Settings>('/acquisition/settings'))
  const [edit, setEdit] = useState<Settings | null>(null)
  const action = useAction()
  const s = edit ?? data
  if (!s) return null
  const set = (patch: Partial<Settings>) => setEdit({ ...s, ...patch })
  return (
    <Section title={a('sources.settings')}>
      <form
        className="tools-grid"
        onSubmit={(e) => {
          e.preventDefault()
          void action.run(async () => {
            await api('/acquisition/settings', 'PUT', s)
            return a('sources.saved')
          })
        }}
      >
        <label className="tools-check">
          <input type="checkbox" checked={s.mp3ToM4b} onChange={(e) => set({ mp3ToM4b: e.target.checked })} />
          {a('sources.mp3ToM4b')}
        </label>
        <label>
          {a('sources.m4bBitrate')}
          <select value={s.m4bBitrate} onChange={(e) => set({ m4bBitrate: e.target.value })}>
            {['32k', '48k', '64k', '96k', '128k'].map((b) => (
              <option key={b}>{b}</option>
            ))}
          </select>
        </label>
        <label>
          {a('sources.stallHours')}
          <input type="number" min={0} max={720} value={s.stallHours ?? 6} onChange={(e) => set({ stallHours: Number(e.target.value) })} />
        </label>
        <label>
          {a('sources.triesPerWeek')}
          <input type="number" min={0} max={100} value={s.triesPerWeek ?? 3} onChange={(e) => set({ triesPerWeek: Number(e.target.value) })} />
        </label>
        <label>
          {a('sources.quotaLimit')}
          <input type="number" min={0} value={s.quota.limit} onChange={(e) => set({ quota: { ...s.quota, limit: Number(e.target.value) } })} />
        </label>
        <label>
          {a('sources.quotaDays')}
          <input type="number" min={1} value={s.quota.days} onChange={(e) => set({ quota: { ...s.quota, days: Number(e.target.value) } })} />
        </label>
        <fieldset className="tools-check">
          <legend className="tools-muted">{a('sources.autoApprove')}</legend>
          {['admin', 'user', 'requester'].map((r) => (
            <label key={r} className="tools-check">
              <input type="checkbox" checked={s.autoApprove.includes(r)} onChange={(e) => set({ autoApprove: e.target.checked ? [...s.autoApprove, r] : s.autoApprove.filter((x) => x !== r) })} />
              {a(`sources.role.${r}` as AcquireKey)}
            </label>
          ))}
        </fieldset>
        <button className="tools-primary" disabled={action.busy}>
          {a('common.save')}
        </button>
      </form>
      <Notice message={action.message} />
    </Section>
  )
}

function Blocklist() {
  const { data, reload } = useLoad(() => api<{ blocklist: { id: string; title: string; reason: string | null; createdAt: string }[] }>('/acquisition/blocklist'))
  const action = useAction()
  return (
    <Section title={a('sources.blocklist')}>
      {data && !data.blocklist.length && <p>{a('common.none')}</p>}
      <ul className="tools-list">
        {(data?.blocklist ?? []).map((b) => (
          <li key={b.id} className="tools-item">
            <div>
              <strong>{b.title}</strong>
              <div className="tools-muted">
                {b.reason} · {when(b.createdAt)}
              </div>
            </div>
            <button disabled={action.busy} onClick={() => action.run(async () => void (await api(`/acquisition/blocklist/${b.id}`, 'DELETE'), reload()))}>
              {a('sources.unblock')}
            </button>
          </li>
        ))}
      </ul>
    </Section>
  )
}

/** Admin page: where books come from (indexers), where they download (clients), and the rules. */
export function SourcesPage() {
  if (storedUser()?.role !== 'admin') return <p>{a('common.adminOnly')}</p>
  return (
    <RequireSignIn>
      <Connections kind="indexers" />
      <Prowlarr />
      <Connections kind="clients" />
      <Profiles />
      <SettingsForm />
      <Blocklist />
    </RequireSignIn>
  )
}
