import { useState, type FormEvent } from 'react'
import { askSecret, confirmRemove } from '../components/ask'
import { useApp } from '../context'
import { t } from '../i18n'
import { api } from '../tools/api'
import { Notice, Section, useAction, useLoad } from '../tools/ui'
import { AccessEditor, limited, type ManagedAccount } from './AccessEditor'
import { SignInSettings } from './SignInSettings'
import { AudiobookshelfMigration } from './AudiobookshelfMigration'
import { RemoteFolders } from './RemoteFolders'
import { ReferenceImports } from './ReferenceImports'
import { DiscoverySources } from './DiscoverySources'
import { OutsideApps } from './OutsideApps'
import { Backups } from './Backups'
import { Invites } from './Invites'
import { ShareSettings } from './ShareSettings'
import { UploadSettings } from './UploadSettings'

interface AdminLibrary {
  id: string
  name: string
  type: string
  folders: string[]
  template: string | null
  writeMetadata?: boolean
  joinBooks?: boolean
  readDetails?: boolean
  packPictures?: boolean
  lastScan?: { finishedAt: string | null; added: number; missing: number; error: string | null; problems: string[]; moreProblems: number } | null
}
interface LibraryTypeInfo {
  type: string
  description: string
}
type Account = ManagedAccount
interface FolderListing {
  path: string
  parent: string | null
  folders: { name: string; path: string }[]
}

/** Server administration: libraries and their folders, accounts, and the inbox folder. */
export function AdminPage() {
  const { user } = useApp()
  if (user?.role !== 'admin') return <p>{t('admin.adminsOnly')}</p>
  return (
    <>
      <Libraries />
      <RemoteFolders />
      <ReferenceImports />
      <Accounts />
      <Invites />
      <SignInSettings />
      <OutsideApps />
      <ServerSettings />
      <UploadSettings />
      <ShareSettings />
      <Backups />
      <DiscoverySources />
      <SearchIndex />
      <AudiobookshelfMigration />
    </>
  )
}

/** Lets an admin walk the server's folders and pick one, since the paths are the container's, not their computer's. */
function FolderPicker({ label, onPick }: { label: string; onPick: (path: string) => void }) {
  const [at, setAt] = useState<string | undefined>(undefined)
  const [open, setOpen] = useState(false)
  const { data, error } = useLoad(() => (open ? api<FolderListing>(`/admin/folders${at ? `?path=${encodeURIComponent(at)}` : ''}`) : Promise.resolve(null)), [open, at])
  if (!open)
    return (
      <button type="button" onClick={() => setOpen(true)}>
        {label}
      </button>
    )
  return (
    <div className="folder-picker" role="group" aria-label={label}>
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <p>
            <strong>{data.path}</strong>{' '}
            <button
              type="button"
              onClick={() => {
                onPick(data.path)
                setOpen(false)
              }}
            >
              {t('admin.useFolder')}
            </button>{' '}
            <button type="button" onClick={() => setOpen(false)}>
              {t('common.cancel')}
            </button>
          </p>
          <ul>
            {data.parent && (
              <li>
                <button type="button" className="link" onClick={() => setAt(data.parent!)}>
                  {t('admin.upFolder')}
                </button>
              </li>
            )}
            {data.folders.map((f) => (
              <li key={f.path}>
                <button type="button" className="link" onClick={() => setAt(f.path)}>
                  {f.name}
                </button>
              </li>
            ))}
            {!data.folders.length && <li className="muted">{t('admin.noSubfolders')}</li>}
          </ul>
        </>
      )}
    </div>
  )
}

/** When the library was last looked over, and which files were left out and why. */
function LastScan({ scan }: { scan: NonNullable<AdminLibrary['lastScan']> }) {
  const left = scan.problems.length + scan.moreProblems
  return (
    <div className="muted">
      {scan.finishedAt && <p>{t('admin.lastScan', { when: new Date(scan.finishedAt).toLocaleString(), added: String(scan.added) })}</p>}
      {scan.error && <p>{t('admin.scanFailed', { message: scan.error })}</p>}
      {scan.missing > 0 && <p>{t('admin.scanMissing', { count: scan.missing })}</p>}
      {left > 0 && (
        <details>
          <summary>{t('admin.scanProblems', { count: left })}</summary>
          <ul>
            {scan.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
            {scan.moreProblems > 0 && <li>{t('admin.scanMore', { count: scan.moreProblems })}</li>}
          </ul>
        </details>
      )}
    </div>
  )
}

function Libraries() {
  const { data, reload } = useLoad(() => api<{ libraries: AdminLibrary[]; types: LibraryTypeInfo[] }>('/admin/libraries'))
  const action = useAction()
  const [name, setName] = useState('')
  const [type, setType] = useState('books')
  const [folders, setFolders] = useState<string[]>([])
  const [typed, setTyped] = useState('')

  const add = (e: FormEvent) => {
    e.preventDefault()
    const all = typed.trim() ? [...folders, typed.trim()] : folders
    void action.run(async () => {
      await api('/admin/libraries', 'POST', { name, type, folders: type === 'physical' ? [] : all })
      setName('')
      setFolders([])
      setTyped('')
      reload()
      return t('admin.libraryAdded', { name })
    })
  }

  const types = data?.types ?? []
  return (
    <Section title={t('admin.libraries')}>
      <p className="muted">{t('admin.librariesHelp')}</p>
      {data && !data.libraries.length && <p>{t('admin.noLibraries')}</p>}
      <ul className="admin-list">
        {data?.libraries.map((l) => (
          <li key={l.id}>
            <div>
              <strong>{l.name}</strong> <span className="muted">{t(`libtype.${l.type}` as never)}</span>
              <ul className="muted">
                {l.folders.map((f) => (
                  <li key={f}>
                    <code>{f}</code>
                  </li>
                ))}
              </ul>
              {l.type !== 'physical' && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={!!l.writeMetadata}
                    disabled={action.busy}
                    onChange={(e) =>
                      void action.run(async () => {
                        await api(`/admin/libraries/${l.id}`, 'PATCH', { writeMetadata: e.target.checked })
                        reload()
                      })
                    }
                  />{' '}
                  {t('admin.writeMetadata')}
                </label>
              )}
              {l.type !== 'physical' && l.type !== 'periodicals' && l.type !== 'podcasts' && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={l.joinBooks !== false}
                    disabled={action.busy}
                    onChange={(e) =>
                      void action.run(async () => {
                        await api(`/admin/libraries/${l.id}`, 'PATCH', { joinBooks: e.target.checked })
                        reload()
                      })
                    }
                  />{' '}
                  {t('admin.joinBooks')}
                </label>
              )}
              {l.type !== 'physical' && l.type !== 'periodicals' && l.type !== 'podcasts' && l.type !== 'audiobooks' && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={l.readDetails !== false}
                    disabled={action.busy}
                    onChange={(e) =>
                      void action.run(async () => {
                        await api(`/admin/libraries/${l.id}`, 'PATCH', { readDetails: e.target.checked })
                        reload()
                      })
                    }
                  />{' '}
                  {t('admin.readDetails')}
                </label>
              )}
              {(l.type === 'comics' || l.type === 'manga') && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={!!l.packPictures}
                    disabled={action.busy}
                    onChange={(e) =>
                      void action.run(async () => {
                        await api(`/admin/libraries/${l.id}`, 'PATCH', { packPictures: e.target.checked })
                        reload()
                      })
                    }
                  />{' '}
                  {t('admin.packPictures')}
                </label>
              )}
              {l.lastScan && <LastScan scan={l.lastScan} />}
            </div>
            <div className="row">
              {l.type !== 'physical' && (
                <button
                  disabled={action.busy}
                  onClick={() =>
                    action.run(async () => {
                      await api(`/admin/libraries/${l.id}/scan`, 'POST')
                      return t('admin.scanStarted', { name: l.name })
                    })
                  }
                >
                  {t('admin.scan')}
                </button>
              )}
              <button
                className="danger"
                disabled={action.busy}
                onClick={async () => {
                  if (!(await confirmRemove(t('admin.removeLibraryConfirm', { name: l.name }), t('admin.remove')))) return
                  void action.run(async () => {
                    await api(`/admin/libraries/${l.id}`, 'DELETE')
                    reload()
                    return t('admin.libraryRemoved', { name: l.name })
                  })
                }}
              >
                {t('admin.remove')}
              </button>
            </div>
          </li>
        ))}
      </ul>
      <Notice message={action.message} />
      <form className="admin-form" onSubmit={add} aria-labelledby="add-library">
        <h3 id="add-library">{t('admin.addLibrary')}</h3>
        <label>
          {t('admin.libraryName')}
          <input value={name} onChange={(e) => setName(e.target.value)} required />
        </label>
        <label>
          {t('admin.libraryType')}
          <select value={type} onChange={(e) => setType(e.target.value)}>
            {types.map((ty) => (
              <option key={ty.type} value={ty.type}>
                {t(`libtype.${ty.type}` as never)}
              </option>
            ))}
          </select>
        </label>
        <p className="muted">{types.find((ty) => ty.type === type)?.description}</p>
        {type !== 'physical' && (
          <fieldset>
            <legend>{t('admin.folders')}</legend>
            <p className="muted">{t('admin.foldersHelp')}</p>
            <ul>
              {folders.map((f) => (
                <li key={f}>
                  <code>{f}</code>{' '}
                  <button type="button" className="link" onClick={() => setFolders(folders.filter((x) => x !== f))}>
                    {t('admin.remove')}
                  </button>
                </li>
              ))}
            </ul>
            <label>
              {t('admin.folderPath')}
              <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="/books" />
            </label>
            <FolderPicker label={t('admin.browseFolders')} onPick={(p) => setFolders((list) => (list.includes(p) ? list : [...list, p]))} />
          </fieldset>
        )}
        <button className="primary" disabled={action.busy}>
          {t('admin.addLibrary')}
        </button>
      </form>
    </Section>
  )
}

function Accounts() {
  const { user } = useApp()
  const { data, reload } = useLoad(() => api<{ users: Account[]; roles: string[] }>('/admin/users'))
  const libraries = useLoad(() => api<{ libraries: { id: string; name: string }[] }>('/admin/libraries'))
  const [editing, setEditing] = useState<string | null>(null)
  const action = useAction()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [role, setRole] = useState('user')
  const roles = data?.roles ?? ['admin', 'user', 'requester', 'guest']

  const add = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      await api('/admin/users', 'POST', { username, password, role })
      setUsername('')
      setPassword('')
      reload()
      return t('admin.accountAdded', { name: username })
    })
  }

  return (
    <Section title={t('admin.accounts')}>
      <p className="muted">{t('admin.rolesHelp')}</p>
      <div className="table-scroll">
      <table className="admin-table">
        <thead>
          <tr>
            <th scope="col">{t('login.username')}</th>
            <th scope="col">{t('admin.role')}</th>
            <th scope="col">{t('admin.badges')}</th>
            <th scope="col">
              <span className="sr-only">{t('admin.actions')}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {data?.users.map((u) => [
            <tr key={u.id}>
              <th scope="row">{u.username}</th>
              <td>
                <select
                  aria-label={t('admin.roleOf', { name: u.username })}
                  value={u.role}
                  disabled={action.busy}
                  onChange={(e) =>
                    action.run(async () => {
                      await api(`/admin/users/${u.id}`, 'PATCH', { role: e.target.value })
                      reload()
                      return t('admin.saved')
                    })
                  }
                >
                  {roles.map((r) => (
                    <option key={r} value={r}>
                      {t(`role.${r}` as never)}
                    </option>
                  ))}
                </select>
              </td>
              <td>
                {[
                  u.disabled && t('admin.badgeOff'),
                  !u.hasPassword && !u.linkedSignOn && t('admin.badgeNoPassword'),
                  u.twoFactor && t('admin.badge2fa'),
                  u.linkedSignOn && t('admin.badgeSso'),
                  u.access && limited(u.access) && t('admin.badgeLimited')
                ]
                  .filter(Boolean)
                  .join(', ')}
              </td>
              <td className="row">
                <button aria-expanded={editing === u.id} onClick={() => setEditing(editing === u.id ? null : u.id)}>
                  {t('admin.access')}
                </button>
                <button
                  disabled={action.busy}
                  onClick={async () => {
                    const next = await askSecret(t('admin.newPasswordFor', { name: u.username }), t('admin.setPassword'), { minLength: 8 })
                    if (!next) return
                    void action.run(async () => {
                      await api(`/admin/users/${u.id}`, 'PATCH', { password: next })
                      return t('admin.passwordChanged', { name: u.username })
                    })
                  }}
                >
                  {t('admin.setPassword')}
                </button>
                {u.id !== user?.id && (
                  <button
                    className="danger"
                    disabled={action.busy}
                    onClick={async () => {
                      if (!(await confirmRemove(t('admin.removeAccountConfirm', { name: u.username }), t('admin.remove')))) return
                      void action.run(async () => {
                        await api(`/admin/users/${u.id}`, 'DELETE')
                        reload()
                        return t('admin.accountRemoved', { name: u.username })
                      })
                    }}
                  >
                    {t('admin.remove')}
                  </button>
                )}
              </td>
            </tr>,
            editing === u.id && (
              <tr key={`${u.id}-access`}>
                <td colSpan={4}>
                  <AccessEditor account={u} libraries={libraries.data?.libraries ?? []} self={u.id === user?.id} onSaved={reload} />
                </td>
              </tr>
            )
          ])}
        </tbody>
      </table>
      </div>
      <Notice message={action.message} />
      <form className="admin-form" onSubmit={add} aria-labelledby="add-account">
        <h3 id="add-account">{t('admin.addAccount')}</h3>
        <label>
          {t('login.username')}
          <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" required />
        </label>
        <label>
          {t('login.password')}
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" minLength={8} required />
        </label>
        <label>
          {t('admin.role')}
          <select value={role} onChange={(e) => setRole(e.target.value)}>
            {roles.map((r) => (
              <option key={r} value={r}>
                {t(`role.${r}` as never)}
              </option>
            ))}
          </select>
        </label>
        <button className="primary" disabled={action.busy}>
          {t('admin.addAccount')}
        </button>
      </form>
    </Section>
  )
}

function ServerSettings() {
  const { data, reload } = useLoad(() => api<{ inboxFolder: string | null }>('/admin/settings'))
  const action = useAction()
  const [inbox, setInbox] = useState<string | null>(null)
  const value = inbox ?? data?.inboxFolder ?? ''
  const save = (folder: string) =>
    action.run(async () => {
      await api('/admin/settings', 'PUT', { inboxFolder: folder })
      setInbox(null)
      reload()
      return t('admin.saved')
    })
  return (
    <Section title={t('admin.server')}>
      <form
        className="admin-form"
        onSubmit={(e) => {
          e.preventDefault()
          void save(value)
        }}
      >
        <label>
          {t('admin.inboxFolder')}
          <input value={value} onChange={(e) => setInbox(e.target.value)} placeholder="/inbox" />
        </label>
        <p className="muted">{t('admin.inboxHelp')}</p>
        <div className="row">
          <FolderPicker label={t('admin.browseFolders')} onPick={(p) => setInbox(p)} />
          <button className="primary" disabled={action.busy}>
            {t('common.save')}
          </button>
        </div>
      </form>
      <Notice message={action.message} />
    </Section>
  )
}

/** The text index behind "search inside books": how far it has got, and switching it off. */
function SearchIndex() {
  const { client } = useApp()
  const { data, reload } = useLoad(() => client.searchStatus())
  const action = useAction()
  return (
    <Section title={t('admin.search')}>
      <p className="muted">{t('admin.searchIntro')}</p>
      {data && (
        <>
          <label>
            <input
              type="checkbox"
              checked={data.enabled}
              disabled={action.busy}
              onChange={(e) =>
                action.run(async () => {
                  await client.setFullTextSearch(e.target.checked)
                  reload()
                })
              }
            />{' '}
            {t('admin.searchOn')}
          </label>
          <p>{t('admin.searchStats', { books: String(data.books), passages: String(data.passages), failed: String(data.failed), empty: String(data.empty) })}</p>
          {data.running && <p aria-live="polite">{t('admin.searchRunning')}</p>}
          {data.problems.length > 0 && (
            <ul className="plain muted">
              {data.problems.map((p) => (
                <li key={p.fileId}>
                  <a href={`#/work/${p.workId}`}>{p.workId.slice(0, 8)}</a>: {p.error}
                </li>
              ))}
            </ul>
          )}
          {data.enabled && (
            <div className="row">
              <button
                disabled={action.busy}
                onClick={() =>
                  action.run(async () => {
                    await client.reindexSearch()
                    reload()
                    return t('admin.searchStarted')
                  })
                }
              >
                {t('admin.searchNow')}
              </button>
              <button
                disabled={action.busy}
                onClick={() =>
                  action.run(async () => {
                    await client.reindexSearch(true)
                    reload()
                    return t('admin.searchStarted')
                  })
                }
              >
                {t('admin.searchAll')}
              </button>
            </div>
          )}
        </>
      )}
      <Notice message={action.message} />
    </Section>
  )
}
