import { useEffect, useState, type FormEvent } from 'react'
import { confirmRemove } from '../components/ask'
import { ways } from '../lib/waysText'
import { t } from '../i18n'
import { api } from '../tools/api'
import { Notice, Section, useAction, useLoad } from '../tools/ui'

type Cloud = 'gdrive' | 'dropbox' | 'onedrive'
const CLOUDS: string[] = ['gdrive', 'dropbox', 'onedrive'] satisfies Cloud[]

interface Remote {
  id: string
  libraryId: string
  kind: 'webdav' | 'sftp' | Cloud
  url: string
  username: string
  password: string
  privateKey: string
  hostKey: string | null
  folder: string
  removeGone: boolean
  enabled: boolean
  checkedAt: string | null
  lastError: string | null
  report: { files: number; bytes: number; copied: number; removed: number; problems: string[]; moreProblems: number } | null
  /** How far a copy that is running has come, 0 to 1. */
  copying: number | null
}

const EMPTY = { kind: 'webdav' as Remote['kind'], url: '', username: '', password: '', privateKey: '', libraryId: '', folder: '', removeGone: false }
const gigabytes = (n: number) => (n / 1024 ** 3).toLocaleString(undefined, { maximumFractionDigits: 1 })

/** Folders on another computer whose books are copied into a library. */
export function RemoteFolders() {
  const { data, reload } = useLoad(() => api<{ keptIn: string; folders: Remote[] }>('/admin/remote-folders'))
  const libraries = useLoad(() => api<{ libraries: { id: string; name: string; type: string }[] }>('/admin/libraries')).data?.libraries.filter((l) => l.type !== 'physical') ?? []
  const [form, setForm] = useState(EMPTY)
  /** The folder being changed; null when the form adds one. */
  const [editing, setEditing] = useState<string | null>(null)
  /** A sign-in to Dropbox or OneDrive that was begun: its page, and the codes that go with it. */
  const [signIn, setSignIn] = useState<{ url: string; userCode?: string; code?: string } | null>(null)
  /** What the finished sign-in gave. A code works once, so this is kept in case the rest has to be put right. */
  const [ticket, setTicket] = useState('')
  const action = useAction()
  const copying = data?.folders.some((f) => f.copying !== null) ?? false
  useEffect(() => {
    if (!copying) return
    const timer = setInterval(reload, 3000)
    return () => clearInterval(timer)
  }, [copying])
  if (!data) return null
  const set = (change: Partial<typeof EMPTY>) => setForm((f) => ({ ...f, ...change }))
  const libraryId = form.libraryId || libraries[0]?.id || ''
  const cloud = CLOUDS.includes(form.kind)
  const app = form.kind === 'dropbox' || form.kind === 'onedrive'
  const forgetSignIn = () => {
    setSignIn(null)
    setTicket('')
  }
  const begin = () =>
    void action.run(async () => {
      setTicket('')
      setSignIn(await api('/admin/remote-folders/sign-in', 'POST', { kind: form.kind, username: form.username }))
    })
  /** Trades the code for a sign-in, once. */
  const finish = async () => {
    if (!app || ticket || !signIn?.code) return ticket || undefined
    const r = await api<{ ticket: string }>('/admin/remote-folders/sign-in', 'POST', { kind: form.kind, username: form.username, password: form.password, code: signIn.code, id: editing ?? undefined })
    setTicket(r.ticket)
    return r.ticket
  }
  const done = () => {
    setForm(EMPTY)
    forgetSignIn()
    setEditing(null)
  }
  const save = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      const signedIn = await finish()
      if (editing) {
        const { url, username, password, privateKey, removeGone } = form
        await api(`/admin/remote-folders/${editing}`, 'PATCH', { url, username, password, privateKey, removeGone, ticket: signedIn })
      } else await api('/admin/remote-folders', 'POST', { ...form, libraryId, folder: form.folder || undefined, ticket: signedIn })
      done()
      reload()
      return editing ? t('admin.saved') : ways('remote.added')
    })
  }
  const run = (work: () => Promise<unknown>, said?: string) =>
    void action.run(async () => {
      await work()
      reload()
      return said
    })
  return (
    <Section title={ways('remote.title')}>
      <p className="muted">{ways('remote.help')}</p>
      <ul className="admin-list">
        {data.folders.map((f) => (
          <li key={f.id}>
            <div>
              <strong>{f.url}</strong> <span className="muted">{libraries.find((l) => l.id === f.libraryId)?.name}</span>
              <p className="muted">
                {ways('remote.keptIn')} <code>{f.folder}</code>
              </p>
              {f.copying !== null ? (
                <p role="status">{ways('remote.copying', { percent: String(Math.round(f.copying * 100)) })}</p>
              ) : (
                f.checkedAt &&
                f.report && <p className="muted">{ways('remote.checked', { when: new Date(f.checkedAt).toLocaleString(), count: f.report.files, size: gigabytes(f.report.bytes) })}</p>
              )}
              {!f.enabled && <p className="muted">{ways('remote.paused')}</p>}
              {f.lastError && <p className="error">{f.lastError}</p>}
              {!!f.report?.problems.length && (
                <details>
                  <summary>{ways('remote.problems', { count: f.report.problems.length + f.report.moreProblems })}</summary>
                  <ul>
                    {f.report.problems.map((p) => (
                      <li key={p}>{p}</li>
                    ))}
                  </ul>
                </details>
              )}
              {f.hostKey && (
                <p className="muted">
                  {ways('remote.hostKey')} <code>{f.hostKey}</code>
                </p>
              )}
            </div>
            <div className="actions" role="group" aria-label={ways('remote.actions', { name: f.url })}>
              <button type="button" disabled={action.busy || f.copying !== null} onClick={() => run(() => api(`/admin/remote-folders/${f.id}/copy`, 'POST'))}>
                {ways('remote.copyNow')}
              </button>
              <button
                type="button"
                disabled={action.busy}
                onClick={() => {
                  setEditing(f.id)
                  forgetSignIn()
                  setForm({ kind: f.kind, url: f.url, username: f.username, password: f.password, privateKey: f.privateKey, libraryId: f.libraryId, folder: f.folder, removeGone: f.removeGone })
                }}
              >
                {ways('remote.change')}
              </button>
              <button type="button" disabled={action.busy} onClick={() => run(() => api(`/admin/remote-folders/${f.id}`, 'PATCH', { enabled: !f.enabled }))}>
                {f.enabled ? ways('remote.pause') : ways('remote.goOn')}
              </button>
              <button
                type="button"
                className="danger"
                disabled={action.busy}
                onClick={async () => {
                  if (!(await confirmRemove(ways('remote.removeConfirm', { name: f.url }), t('admin.remove')))) return
                  if (editing === f.id) done()
                  run(() => api(`/admin/remote-folders/${f.id}`, 'DELETE'))
                }}
              >
                {t('admin.remove')}
              </button>
            </div>
          </li>
        ))}
      </ul>
      {!libraries.length ? (
        <p className="muted">{ways('remote.noLibrary')}</p>
      ) : (
        <form className="admin-form" onSubmit={save} aria-labelledby="remote-form">
          <h3 id="remote-form">{editing ? ways('remote.changing') : ways('remote.add')}</h3>
          {!editing && (
            <label>
              {ways('remote.kind')}
              <select value={form.kind} onChange={(e) => {
                  forgetSignIn()
                  set({ kind: e.target.value as Remote['kind'], username: '', password: '', privateKey: '' })
                }}>
                <option value="webdav">{ways('remote.webdav')}</option>
                <option value="sftp">{ways('remote.sftp')}</option>
                <option value="gdrive">{ways('remote.gdrive')}</option>
                <option value="dropbox">{ways('remote.dropbox')}</option>
                <option value="onedrive">{ways('remote.onedrive')}</option>
              </select>
            </label>
          )}
          {cloud ? (
            <>
              <label>
                {ways(form.kind === 'gdrive' ? 'remote.driveLink' : 'remote.place')}
                <input value={form.url} onChange={(e) => set({ url: e.target.value })} placeholder={form.kind === 'gdrive' ? 'https://drive.google.com/drive/folders/…' : '/Books'} required={form.kind === 'gdrive'} spellCheck={false} autoComplete="off" />
              </label>
              {form.kind === 'gdrive' && (
                <label>
                  {ways('remote.serviceKey')}
                  <textarea rows={4} value={form.privateKey} onChange={(e) => set({ privateKey: e.target.value })} placeholder='{ "type": "service_account", …' required spellCheck={false} autoComplete="off" />
                </label>
              )}
              {app && (
                <>
                  <label>
                    {ways(form.kind === 'dropbox' ? 'remote.appId' : 'remote.clientId')}
                    <input
                      value={form.username}
                      onChange={(e) => {
                        forgetSignIn()
                        set({ username: e.target.value })
                      }}
                      required
                      spellCheck={false}
                      autoComplete="off"
                    />
                  </label>
                  {form.kind === 'dropbox' && (
                    <label>
                      {ways('remote.appSecret')}
                      <input type="password" value={form.password} onChange={(e) => set({ password: e.target.value })} required autoComplete="new-password" />
                    </label>
                  )}
                </>
              )}
              <p className="muted">{ways(form.kind === 'gdrive' ? 'remote.serviceKeyHelp' : 'remote.appHelp')}</p>
              {app && (
                <div className="actions">
                  <button type="button" disabled={action.busy || !form.username.trim()} onClick={begin}>
                    {ways('remote.signIn')}
                  </button>
                  {signIn && (
                    <a href={signIn.url} target="_blank" rel="noreferrer">
                      {ways(form.kind === 'dropbox' ? 'remote.openDropbox' : 'remote.openOnedrive')}
                    </a>
                  )}
                </div>
              )}
              {signIn?.userCode && (
                <p role="status">
                  {ways('remote.typeCode')} <strong>{signIn.userCode}</strong>
                </p>
              )}
              {signIn && form.kind === 'dropbox' && (
                <label>
                  {ways('remote.code')}
                  <input
                    value={signIn.code ?? ''}
                    onChange={(e) => {
                      setTicket('')
                      setSignIn({ ...signIn, code: e.target.value.trim() })
                    }}
                    required
                    spellCheck={false}
                    autoComplete="off"
                  />
                </label>
              )}
            </>
          ) : (
            <>
              <label>
                {ways('remote.address')}
                <input value={form.url} onChange={(e) => set({ url: e.target.value })} placeholder={form.kind === 'sftp' ? 'sftp://nas/books' : 'https://cloud.example.org/remote.php/dav/files/name/Books'} required spellCheck={false} autoComplete="off" />
              </label>
              <label>
                {ways('remote.username')}
                <input value={form.username} onChange={(e) => set({ username: e.target.value })} autoComplete="off" spellCheck={false} required={form.kind === 'sftp'} />
              </label>
              <label>
                {form.kind === 'sftp' ? ways('remote.passwordOrUnlock') : ways('remote.password')}
                <input type="password" value={form.password} onChange={(e) => set({ password: e.target.value })} autoComplete="new-password" />
              </label>
              {form.kind === 'sftp' && (
                <label>
                  {ways('remote.privateKey')}
                  <textarea rows={3} value={form.privateKey} onChange={(e) => set({ privateKey: e.target.value })} spellCheck={false} autoComplete="off" />
                </label>
              )}
            </>
          )}
          {!editing && (
            <>
              <label>
                {ways('remote.library')}
                <select value={libraryId} onChange={(e) => set({ libraryId: e.target.value })}>
                  {libraries.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {ways('remote.folder')}
                <input value={form.folder} onChange={(e) => set({ folder: e.target.value })} placeholder={data.keptIn} spellCheck={false} />
              </label>
            </>
          )}
          <label className="check">
            <input type="checkbox" checked={form.removeGone} onChange={(e) => set({ removeGone: e.target.checked })} /> {ways('remote.removeGone')}
          </label>
          <div className="actions">
            <button className="primary" disabled={action.busy}>
              {editing ? ways('remote.save') : ways('remote.addRun')}
            </button>
            {editing && (
              <button type="button" onClick={done}>
                {ways('remote.cancel')}
              </button>
            )}
          </div>
        </form>
      )}
      <Notice message={action.message} />
    </Section>
  )
}
