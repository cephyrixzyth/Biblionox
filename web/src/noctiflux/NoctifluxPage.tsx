import { useEffect, useState, type FormEvent } from 'react'
import { useApp } from '../context'
import { t } from '../i18n'
import { api } from '../tools/api'
import { Notice, Section, useAction, useLoad } from '../tools/ui'
import { RunLine } from './NoctifluxPanel'
import { bytes, hf, type NoctifluxKey, type Run } from './strings'

interface ActionSetting {
  flowUid?: string | null
  flowName?: string | null
  dropFlow?: number | null
}
interface Settings {
  enabled: boolean
  url: string
  token: string
  transport: 'shared' | 'upload'
  dropUrl: string
  stagingDir: string
  mappings: { from: string; to: string }[]
  actions: Record<string, ActionSetting>
  comicMaxHeight: number
  comicQuality: number
  inbox: { unpack: boolean; comics: boolean; ebooks: boolean }
  forgeUrl: string
  forgeKey: string
  transcriptLanguage: string
  loudnessTarget: number
  keepOriginals: boolean
  pollSec: number
}
interface ActionInfo {
  id: string
  kind: 'flow' | 'forge'
  inboxOnly?: boolean
}
interface Flow {
  uid: string
  name: string
}

/** Admin page for the Noctiflux bridge: connection, flows, inbox rules, bulk runs and recent work. */
export function NoctifluxPage() {
  const { user } = useApp()
  const loaded = useLoad(() => api<{ settings: Settings; actions: ActionInfo[] }>('/noctiflux/settings'))
  const [form, setForm] = useState<Settings | null>(null)
  const [flows, setFlows] = useState<Flow[] | null>(null)
  const save = useAction()
  const tools = useAction()

  useEffect(() => {
    if (loaded.data && !form) setForm(loaded.data.settings)
  }, [loaded.data, form])

  if (user?.role !== 'admin') return <p>{t('admin.adminsOnly')}</p>
  if (loaded.error) return <p role="alert">{loaded.error}</p>
  if (!form || !loaded.data) return null
  const set = (patch: Partial<Settings>) => setForm({ ...form, ...patch })
  const flowActions = loaded.data.actions.filter((a) => a.kind === 'flow' && a.id !== 'custom')

  const submit = (e: FormEvent) => {
    e.preventDefault()
    void save.run(async () => {
      const res = await api<{ settings: Settings }>('/noctiflux/settings', 'PUT', form)
      setForm(res.settings)
      return hf('saved')
    })
  }

  const listFlows = () =>
    tools.run(async () => {
      setFlows((await api<{ flows: Flow[] }>('/noctiflux/flows')).flows)
    })

  return (
    <>
      <Section title={hf('title')}>
        <p className="muted">{hf('intro')}</p>
        <form className="admin-form" onSubmit={submit}>
          <h3>{hf('connection')}</h3>
          <label className="check">
            <input type="checkbox" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
            {hf('enabled')}
          </label>
          <label>
            {hf('url')}
            <input value={form.url} placeholder="http://noctiflux:8787" onChange={(e) => set({ url: e.target.value })} />
          </label>
          <label>
            {hf('token')}
            <input type="password" autoComplete="off" value={form.token} onChange={(e) => set({ token: e.target.value })} />
          </label>
          <fieldset>
            <legend>{hf('transport')}</legend>
            {(['shared', 'upload'] as const).map((tr) => (
              <label key={tr} className="check">
                <input type="radio" name="transport" checked={form.transport === tr} onChange={() => set({ transport: tr })} />
                {hf(`transport.${tr}`)}
              </label>
            ))}
          </fieldset>
          {form.transport === 'upload' && (
            <label>
              {hf('dropUrl')}
              <input value={form.dropUrl} onChange={(e) => set({ dropUrl: e.target.value })} />
            </label>
          )}
          <label>
            {hf('staging')}
            <input value={form.stagingDir} onChange={(e) => set({ stagingDir: e.target.value })} />
          </label>
          <p className="muted">{hf('stagingHelp')}</p>
          <fieldset>
            <legend>{hf('mappings')}</legend>
            <p className="muted">{hf('mappingsHelp')}</p>
            {form.mappings.map((m, i) => (
              <div key={i} className="row wrap">
                <input aria-label={hf('mapFrom')} placeholder={hf('mapFrom')} value={m.from} onChange={(e) => set({ mappings: form.mappings.map((x, j) => (j === i ? { ...x, from: e.target.value } : x)) })} />
                <input aria-label={hf('mapTo')} placeholder={hf('mapTo')} value={m.to} onChange={(e) => set({ mappings: form.mappings.map((x, j) => (j === i ? { ...x, to: e.target.value } : x)) })} />
                <button type="button" onClick={() => set({ mappings: form.mappings.filter((_, j) => j !== i) })}>
                  {hf('remove')}
                </button>
              </div>
            ))}
            <button type="button" onClick={() => set({ mappings: [...form.mappings, { from: '', to: '' }] })}>
              {hf('addMapping')}
            </button>
          </fieldset>

          <h3>{hf('flows')}</h3>
          <p className="muted">{hf('flowsHelp')}</p>
          <div className="row wrap">
            <button
              type="button"
              disabled={tools.busy}
              onClick={() =>
                void tools.run(async () => {
                  // What is typed is saved first: the server works from the saved address and token.
                  const saved = (await api<{ settings: Settings }>('/noctiflux/settings', 'PUT', form)).settings
                  const res = await api<{ report: { flowName: string; outcome: string; note?: string }[]; settings: Settings }>('/noctiflux/install-flows', 'POST', {})
                  setForm({ ...saved, actions: res.settings.actions })
                  const ok = res.report.filter((r) => r.outcome !== 'missing').map((r) => r.flowName)
                  const missing = res.report.filter((r) => r.outcome === 'missing').map((r) => `${r.flowName} (${r.note ?? ''})`)
                  return [ok.length ? hf('installDone', { list: ok.join(', ') }) : '', missing.length ? hf('installMissing', { list: missing.join('; ') }) : ''].join(' ').trim()
                })
              }
            >
              {hf('install')}
            </button>
            <button
              type="button"
              disabled={tools.busy}
              onClick={() =>
                void tools.run(async () => {
                  const saved = (await api<{ settings: Settings }>('/noctiflux/settings', 'PUT', form)).settings
                  const res = await api<{ settings: Settings }>('/noctiflux/install-flows', 'POST', { rebuild: true })
                  setForm({ ...saved, actions: res.settings.actions })
                  return hf('saved')
                })
              }
            >
              {hf('rebuild')}
            </button>
            <button type="button" disabled={tools.busy} onClick={() => void listFlows()}>
              {hf('loadFlows')}
            </button>
          </div>
          <table className="admin-table">
            <tbody>
              {flowActions.map((a) => {
                const cur = form.actions[a.id] ?? {}
                const setAction = (patch: ActionSetting) => set({ actions: { ...form.actions, [a.id]: { ...cur, ...patch } } })
                return (
                  <tr key={a.id}>
                    <th scope="row">{hf(`action.${a.id}` as NoctifluxKey)}</th>
                    <td>
                      {form.transport === 'shared' ? (
                        flows ? (
                          <select
                            aria-label={hf(`action.${a.id}` as NoctifluxKey)}
                            value={cur.flowUid ?? ''}
                            onChange={(e) => setAction({ flowUid: e.target.value || null, flowName: flows.find((f) => f.uid === e.target.value)?.name ?? null })}
                          >
                            <option value="">{hf('flowNone')}</option>
                            {flows.map((f) => (
                              <option key={f.uid} value={f.uid}>
                                {f.name}
                              </option>
                            ))}
                          </select>
                        ) : (
                          (cur.flowName ?? hf('flowNone'))
                        )
                      ) : (
                        <label>
                          {hf('dropFlow')}{' '}
                          <input type="number" min={1} value={cur.dropFlow ?? ''} onChange={(e) => setAction({ dropFlow: e.target.value ? Number(e.target.value) : null })} />
                        </label>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          <label>
            {hf('comicMaxHeight')}
            <input type="number" min={0} max={20000} value={form.comicMaxHeight} onChange={(e) => set({ comicMaxHeight: Number(e.target.value) })} />
          </label>
          <label>
            {hf('comicQuality')}
            <input type="number" min={1} max={100} value={form.comicQuality} onChange={(e) => set({ comicQuality: Number(e.target.value) })} />
          </label>

          <h3>{hf('inbox')}</h3>
          <p className="muted">{hf('inboxHelp')}</p>
          {(['unpack', 'comics', 'ebooks'] as const).map((k) => (
            <label key={k} className="check">
              <input type="checkbox" checked={form.inbox[k]} onChange={(e) => set({ inbox: { ...form.inbox, [k]: e.target.checked } })} />
              {hf(`inbox.${k}`)}
            </label>
          ))}

          <h3>{hf('forge')}</h3>
          <label>
            {hf('forgeUrl')}
            <input value={form.forgeUrl} placeholder="http://forge:8790" onChange={(e) => set({ forgeUrl: e.target.value })} />
          </label>
          <label>
            {hf('forgeKey')}
            <input type="password" autoComplete="off" value={form.forgeKey} onChange={(e) => set({ forgeKey: e.target.value })} />
          </label>
          <label>
            {hf('transcriptLanguage')}
            <input value={form.transcriptLanguage} size={6} onChange={(e) => set({ transcriptLanguage: e.target.value })} />
          </label>
          <label>
            {hf('loudnessTarget')}
            <input type="number" min={-40} max={-5} step={0.5} value={form.loudnessTarget} onChange={(e) => set({ loudnessTarget: Number(e.target.value) })} />
          </label>
          <label className="check">
            <input type="checkbox" checked={form.keepOriginals} onChange={(e) => set({ keepOriginals: e.target.checked })} />
            {hf('keepOriginals')}
          </label>
          <label>
            {hf('pollSec')}
            <input type="number" min={2} max={600} value={form.pollSec} onChange={(e) => set({ pollSec: Number(e.target.value) })} />
          </label>
          <div className="row">
            <button className="primary" disabled={save.busy}>
              {hf('save')}
            </button>
            <button
              type="button"
              disabled={tools.busy}
              onClick={() =>
                void tools.run(async () => {
                  setForm((await api<{ settings: Settings }>('/noctiflux/settings', 'PUT', form)).settings)
                  const res = await api<{ desk: string | null; forge: string | null; flows: number }>('/noctiflux/test', 'POST')
                  return [res.desk ? hf('testOk', { count: res.flows }) : '', res.forge ? hf('testForgeOk') : ''].join(' ').trim()
                })
              }
            >
              {hf('test')}
            </button>
          </div>
          <Notice message={save.message} />
          <Notice message={tools.message} />
        </form>
      </Section>
      <Bulk actions={loaded.data.actions.filter((a) => !a.inboxOnly && a.id !== 'custom')} />
      <Runs />
    </>
  )
}

function Bulk({ actions }: { actions: ActionInfo[] }) {
  const libraries = useLoad(() => api<{ libraries: { id: string; name: string }[] }>('/admin/libraries'))
  const [libraryId, setLibraryId] = useState('')
  const [action, setAction] = useState(actions[0]?.id ?? '')
  const run = useAction()
  return (
    <Section title={hf('bulk')}>
      <form
        className="row wrap"
        onSubmit={(e) => {
          e.preventDefault()
          void run.run(async () => {
            const res = await api<{ matched: number; started: number }>('/noctiflux/bulk', 'POST', { libraryId, action })
            return hf('bulkStarted', { started: res.started, matched: res.matched })
          })
        }}
      >
        <label>
          {hf('bulkLibrary')}{' '}
          <select value={libraryId} onChange={(e) => setLibraryId(e.target.value)} required>
            <option value="" />
            {libraries.data?.libraries.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {hf('bulkAction')}{' '}
          <select value={action} onChange={(e) => setAction(e.target.value)}>
            {actions.map((a) => (
              <option key={a.id} value={a.id}>
                {hf(`action.${a.id}` as NoctifluxKey)}
              </option>
            ))}
          </select>
        </label>
        <button className="primary" disabled={run.busy || !libraryId}>
          {hf('bulkRun')}
        </button>
      </form>
      <Notice message={run.message} />
    </Section>
  )
}

function Runs() {
  const runs = useLoad(() => api<{ runs: Run[]; saved: { runs: number; saved: number } }>('/noctiflux/runs'))
  const action = useAction()
  return (
    <Section title={hf('runs')}>
      {runs.data && runs.data.saved.runs > 0 && <p>{hf('saved.total', { size: bytes(runs.data.saved.saved), count: runs.data.saved.runs })}</p>}
      <button type="button" onClick={() => runs.reload()}>
        {hf('refresh')}
      </button>
      {runs.data && !runs.data.runs.length && <p className="muted">{hf('noRuns')}</p>}
      <ul className="noctiflux-runs">
        {runs.data?.runs.map((r) => (
          <RunLine
            key={r.id}
            run={r}
            onCancel={() =>
              void action.run(async () => {
                await api(`/noctiflux/runs/${r.id}/cancel`, 'POST')
                runs.reload()
              })
            }
          />
        ))}
      </ul>
      <Notice message={action.message} />
    </Section>
  )
}
