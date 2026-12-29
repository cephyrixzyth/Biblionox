import { useEffect, useState, type FormEvent } from 'react'
import { useApp } from '../context'
import { t } from '../i18n'
import { href } from '../router'
import { api } from '../tools/api'
import { Notice, Section, useAction, useLoad } from '../tools/ui'
import type { ActionInfo, FileSettings } from './NoctifluxPage'
import { RunLine } from './NoctifluxPanel'
import { bytes, hf, type NoctifluxKey, type Run } from './strings'

/** What Biblionox can do by itself, and so what there is a choice about. */
const SHARED_WORK = ['ebook-epub', 'comic-cbz', 'comic-shrink', 'unpack']

/** Admin page for work on files: inbox rules, page sizes, whole libraries and recent work. */
export function FileToolsPage() {
  const { user } = useApp()
  const loaded = useLoad(() => api<{ settings: FileSettings; actions: ActionInfo[] }>('/noctiflux/settings'))
  const [form, setForm] = useState<FileSettings | null>(null)
  const save = useAction()

  useEffect(() => {
    if (loaded.data && !form) setForm(loaded.data.settings)
  }, [loaded.data, form])

  if (user?.role !== 'admin') return <p>{t('admin.adminsOnly')}</p>
  if (loaded.error) return <p role="alert">{loaded.error}</p>
  if (!form || !loaded.data) return null
  const set = (patch: Partial<FileSettings>) => setForm({ ...form, ...patch })
  const { actions, settings } = loaded.data

  const submit = (e: FormEvent) => {
    e.preventDefault()
    void save.run(async () => {
      const { inbox, comicMaxHeight, comicQuality, keepOriginals } = form
      const res = await api<{ settings: FileSettings }>('/noctiflux/settings', 'PUT', { inbox, comicMaxHeight, comicQuality, keepOriginals, ...(form.enabled ? { actions: form.actions } : {}) })
      setForm(res.settings)
      return hf('saved')
    })
  }

  return (
    <>
      <Section title={hf('files.title')}>
        <p className="muted">
          {hf('files.intro')} {!settings.enabled && <a href={href.page('noctiflux')}>{hf('files.connect')}</a>}
        </p>
        <form className="admin-form" onSubmit={submit}>
          <h3>{hf('inbox')}</h3>
          <p className="muted">{hf('inboxHelp')}</p>
          {(['unpack', 'comics', 'ebooks'] as const).map((k) => (
            <label key={k} className="check">
              <input type="checkbox" checked={form.inbox[k]} onChange={(e) => set({ inbox: { ...form.inbox, [k]: e.target.checked } })} />
              {hf(`inbox.${k}`)}
            </label>
          ))}

          <h3>{hf('files.pages')}</h3>
          <p className="muted">{hf('files.pagesHelp')}</p>
          <label>
            {hf('comicMaxHeight')}
            <input type="number" min={0} max={20000} value={form.comicMaxHeight} onChange={(e) => set({ comicMaxHeight: Number(e.target.value) })} />
          </label>
          <label>
            {hf('comicQuality')}
            <input type="number" min={1} max={100} value={form.comicQuality} onChange={(e) => set({ comicQuality: Number(e.target.value) })} />
          </label>
          <label className="check">
            <input type="checkbox" checked={form.keepOriginals} onChange={(e) => set({ keepOriginals: e.target.checked })} />
            {hf('keepOriginals')}
          </label>

          {settings.enabled && (
            <>
              <h3>{hf('files.who')}</h3>
              <p className="muted">{hf('files.whoHelp')}</p>
              {SHARED_WORK.map((id) => (
                <label key={id}>
                  {hf(`action.${id}` as NoctifluxKey)}
                  <select value={form.actions[id]?.by === 'own' ? 'own' : ''} onChange={(e) => set({ actions: { ...form.actions, [id]: { ...form.actions[id], by: e.target.value === 'own' ? 'own' : null } } })}>
                    <option value="">{hf('files.who.auto')}</option>
                    <option value="own">{hf('files.who.own')}</option>
                  </select>
                </label>
              ))}
            </>
          )}
          <div className="row">
            <button className="primary" disabled={save.busy}>
              {hf('save')}
            </button>
          </div>
          <Notice message={save.message} />
        </form>
      </Section>
      <Bulk actions={actions.filter((a) => !a.inboxOnly && a.id !== 'custom' && (a.kind === 'flow' || (settings.enabled && settings.forgeUrl)))} />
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
