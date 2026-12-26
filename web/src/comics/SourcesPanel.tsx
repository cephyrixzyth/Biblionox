import { confirmRemove } from '../components/ask'
import { useState } from 'react'
import { api } from '../tools/api'
import { Notice, Section, useAction, useLoad } from '../tools/ui'
import { c } from './strings'
import type { Extension, SourceConn, SourceType } from './types'

function SourceForm({ types, existing, onDone }: { types: SourceType[]; existing?: SourceConn; onDone: () => void }) {
  const [pluginId, setPluginId] = useState(existing?.pluginId ?? types[0]?.pluginId ?? '')
  const type = types.find((t) => t.pluginId === pluginId)
  const [form, setForm] = useState({
    name: existing?.name ?? '',
    settings: existing?.settings ?? ({} as Record<string, unknown>),
    enabled: existing?.enabled ?? true,
    priority: existing?.priority ?? 25,
    allowNsfw: existing?.allowNsfw ?? false
  })
  const action = useAction()
  const setSetting = (k: string, v: unknown) => setForm((f) => ({ ...f, settings: { ...f.settings, [k]: v } }))
  return (
    <form
      className="tools-card"
      onSubmit={(e) => {
        e.preventDefault()
        void action.run(async () => {
          await api(`/comics/sources${existing ? `/${existing.id}` : ''}`, existing ? 'PUT' : 'POST', { ...form, pluginId, name: form.name || type?.name })
          onDone()
          return c('sources.saved')
        })
      }}
    >
      <div className="tools-grid">
        {!existing && (
          <label>
            {c('sources.type')}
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
          {c('sources.name')}
          <input value={form.name} placeholder={type?.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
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
          {c('sources.priority')}
          <input type="number" min={0} value={form.priority} onChange={(e) => setForm({ ...form, priority: Number(e.target.value) })} />
        </label>
        <label className="tools-check">
          <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
          {c('sources.enabled')}
        </label>
        <label className="tools-check">
          <input type="checkbox" checked={form.allowNsfw} onChange={(e) => setForm({ ...form, allowNsfw: e.target.checked })} />
          {c('sources.nsfw')}
        </label>
      </div>
      {type?.description && <p className="tools-muted">{type.description}</p>}
      <div className="tools-row">
        <button type="submit" disabled={action.busy}>
          {c('common.save')}
        </button>
        <button type="button" onClick={onDone}>
          {c('common.cancel')}
        </button>
      </div>
      <Notice message={action.message} />
    </form>
  )
}

function Extensions({ source }: { source: SourceConn }) {
  const { data, error, reload } = useLoad(() => api<{ supported: boolean; extensions: Extension[] }>(`/comics/sources/${source.id}/extensions`), [source.id])
  const action = useAction()
  const run = (ext: Extension, what: 'install' | 'update' | 'uninstall') =>
    action.run(async () => {
      await api(`/comics/sources/${source.id}/extensions/${encodeURIComponent(ext.id)}`, 'POST', { action: what })
      reload()
    })
  if (error) return <Notice message={{ text: error, error: true }} />
  if (!data) return <p className="tools-muted">{c('common.loading')}</p>
  if (!data.supported) return null
  return (
    <div className="comics-extensions">
      <h3>{c('sources.extensions')}</h3>
      <p className="tools-muted">{c('sources.extensionsHelp')}</p>
      <Notice message={action.message} />
      {!data.extensions.length ? (
        <p>{c('sources.extensionsEmpty')}</p>
      ) : (
        <ul className="tools-list">
          {data.extensions.map((e) => (
            <li key={e.id} className="tools-row">
              <span>
                <strong>{e.name}</strong> {e.lang && <span className="tools-muted">{e.lang}</span>} {e.version && <span className="tools-muted">v{e.version}</span>}{' '}
                {e.nsfw && <span className="comics-badge">{c('sources.adult')}</span>} {e.obsolete && <span className="comics-badge">{c('sources.obsolete')}</span>}
              </span>
              {e.installed ? (
                <>
                  {e.hasUpdate && (
                    <button disabled={action.busy} onClick={() => void run(e, 'update')}>
                      {c('sources.update')}
                    </button>
                  )}
                  <button disabled={action.busy} onClick={() => void run(e, 'uninstall')}>
                    {c('sources.uninstall')}
                  </button>
                </>
              ) : (
                <button disabled={action.busy} onClick={() => void run(e, 'install')}>
                  {c('sources.install')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** Admins add and change comic sources here. */
export function SourcesPanel({ onChange }: { onChange?: () => void }) {
  const sources = useLoad(() => api<{ sources: SourceConn[] }>('/comics/sources'))
  const types = useLoad(() => api<{ types: SourceType[] }>('/comics/source-types'))
  const [editing, setEditing] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const action = useAction()
  const done = () => {
    setEditing(null)
    sources.reload()
    onChange?.()
  }
  return (
    <Section title={c('sources.title')}>
      <Notice message={action.message} />
      {sources.data && !sources.data.sources.length && <p>{c('sources.empty')}</p>}
      <ul className="tools-list">
        {sources.data?.sources.map((s) => (
          <li key={s.id} className="tools-card">
            {editing === s.id && types.data ? (
              <SourceForm types={types.data.types} existing={s} onDone={done} />
            ) : (
              <>
                <div className="tools-row">
                  <strong>{s.name}</strong>
                  <span className="tools-muted">{s.pluginName}</span>
                  <button onClick={() => setEditing(s.id)}>{c('common.edit')}</button>
                  <button
                    disabled={action.busy}
                    onClick={() =>
                      void action.run(async () => {
                        const r = await api<{ ok: boolean; message?: string }>(`/comics/sources/${s.id}/test`, 'POST')
                        sources.reload()
                        if (!r.ok) throw new Error(r.message ?? 'Test failed')
                        return r.message ?? 'OK'
                      })
                    }
                  >
                    {c('common.test')}
                  </button>
                  <button onClick={() => setOpen(open === s.id ? null : s.id)}>{c('sources.extensions')}</button>
                  <button
                    disabled={action.busy}
                    onClick={async () => {
                      if (!(await confirmRemove(c('sources.removeConfirm', { name: s.name }), c('common.remove')))) return
                      void action.run(async () => {
                        await api(`/comics/sources/${s.id}`, 'DELETE')
                        done()
                        return c('sources.removed', { name: s.name })
                      })
                    }}
                  >
                    {c('common.remove')}
                  </button>
                </div>
                {s.lastError && <p className="tools-error">{c('sources.error', { error: s.lastError })}</p>}
                {open === s.id && <Extensions source={s} />}
              </>
            )}
          </li>
        ))}
      </ul>
      {editing === 'new' && types.data ? (
        types.data.types.length ? (
          <SourceForm types={types.data.types} onDone={done} />
        ) : (
          <p>{c('sources.noTypes')}</p>
        )
      ) : (
        <button onClick={() => setEditing('new')}>{c('sources.add')}</button>
      )}
    </Section>
  )
}
