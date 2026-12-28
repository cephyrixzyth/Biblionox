import { useState, type FormEvent } from 'react'
import { t } from '../i18n'
import { api } from '../tools/api'
import { Notice, useAction } from '../tools/ui'
import { OneTimeLink } from './OneTimeLink'

export interface UserAccess {
  allLibraries: boolean
  libraryIds: string[]
  canDownload: boolean
  maxAgeRating: number | null
  includeUnrated: boolean
  hiddenTags: string[]
  kidsMode: boolean
  kidsPin: boolean
}
export interface ManagedAccount {
  id: string
  username: string
  role: string
  disabled: boolean
  hasPassword: boolean
  email?: string | null
  twoFactor: boolean
  linkedSignOn: boolean
  access: UserAccess
}

/** Whether anything limits what this person sees. */
export const limited = (a: UserAccess) => !a.allLibraries || !a.canDownload || a.maxAgeRating != null || a.hiddenTags.length > 0 || a.kidsMode

/** What one person may see and do, and their sign-in state, for an admin to change. */
export function AccessEditor({ account, libraries, self, onSaved }: { account: ManagedAccount; libraries: { id: string; name: string }[]; self: boolean; onSaved: () => void }) {
  const a = account.access
  const action = useAction()
  const [all, setAll] = useState(a.allLibraries)
  const [libs, setLibs] = useState<string[]>(a.libraryIds)
  const [download, setDownload] = useState(a.canDownload)
  const [age, setAge] = useState(a.maxAgeRating == null ? '' : String(a.maxAgeRating))
  const [unrated, setUnrated] = useState(a.includeUnrated)
  const [tags, setTags] = useState(a.hiddenTags.join(', '))
  const [kids, setKids] = useState(a.kidsMode)
  const [email, setEmail] = useState(account.email ?? '')
  const [resetLink, setResetLink] = useState<string | null>(null)
  const admin = account.role === 'admin'

  const save = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      await api(`/admin/users/${account.id}`, 'PATCH', {
        ...(email !== (account.email ?? '') ? { email } : {}),
        access: {
          allLibraries: all,
          libraryIds: libs,
          canDownload: download,
          maxAgeRating: age === '' ? null : Number(age),
          includeUnrated: unrated,
          hiddenTags: tags
            .split(',')
            .map((x) => x.trim())
            .filter(Boolean),
          kidsMode: kids
        }
      })
      onSaved()
      return t('admin.saved')
    })
  }
  const patch = (body: object, done: string) =>
    action.run(async () => {
      await api(`/admin/users/${account.id}`, 'PATCH', body)
      onSaved()
      return done
    })

  return (
    <form className="admin-form access-editor" onSubmit={save} aria-label={t('admin.accessOf', { name: account.username })}>
      {admin && <p className="muted">{t('admin.rolesHelp')}</p>}
      <fieldset disabled={admin}>
        <legend>{t('admin.libraries')}</legend>
        <label className="check">
          <input type="radio" checked={all} onChange={() => setAll(true)} /> {t('admin.allLibraries')}
        </label>
        <label className="check">
          <input type="radio" checked={!all} onChange={() => setAll(false)} /> {t('admin.someLibraries')}
        </label>
        {!all &&
          libraries.map((l) => (
            <label key={l.id} className="check indent">
              <input type="checkbox" checked={libs.includes(l.id)} onChange={(e) => setLibs(e.target.checked ? [...libs, l.id] : libs.filter((x) => x !== l.id))} /> {l.name}
            </label>
          ))}
      </fieldset>
      <fieldset disabled={admin}>
        <legend>{t('admin.access')}</legend>
        <label className="check">
          <input type="checkbox" checked={download} onChange={(e) => setDownload(e.target.checked)} /> {t('admin.canDownload')}
        </label>
        <label>
          {t('admin.maxAge')}
          <input type="number" min={0} max={21} value={age} onChange={(e) => setAge(e.target.value)} />
        </label>
        <label className="check">
          <input type="checkbox" checked={unrated} onChange={(e) => setUnrated(e.target.checked)} /> {t('admin.includeUnrated')}
        </label>
        <label>
          {t('admin.hiddenTags')}
          <input value={tags} onChange={(e) => setTags(e.target.value)} />
        </label>
      </fieldset>
      <label className="check">
        <input type="checkbox" checked={kids} onChange={(e) => setKids(e.target.checked)} /> {t('admin.kidsMode')}
      </label>
      <label>
        {t('admin.email')}
        <input type="email" autoComplete="off" maxLength={255} value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      <div className="row">
        <button className="primary" disabled={action.busy}>
          {t('common.save')}
        </button>
        {a.kidsPin && (
          <button type="button" disabled={action.busy} onClick={() => patch({ access: { clearKidsPin: true } }, t('admin.saved'))}>
            {t('admin.clearKidsPin')}
          </button>
        )}
        {account.twoFactor && (
          <button type="button" disabled={action.busy} onClick={() => patch({ resetTwoFactor: true }, t('admin.twoFactorReset', { name: account.username }))}>
            {t('admin.resetTwoFactor')}
          </button>
        )}
        {(account.hasPassword || !account.linkedSignOn) && !account.disabled && (
          <button
            type="button"
            disabled={action.busy}
            onClick={() =>
              void action.run(async () => {
                setResetLink(null)
                setResetLink((await api<{ url: string }>(`/admin/users/${account.id}/reset-link`, 'POST')).url)
              })
            }
          >
            {t('admin.resetLink')}
          </button>
        )}
        <button type="button" disabled={action.busy} onClick={() => patch({ signOut: true }, t('admin.signedOutUser', { name: account.username }))}>
          {t('admin.signOutUser')}
        </button>
        {!self && (
          <label className="check">
            <input type="checkbox" checked={account.disabled} disabled={action.busy} onChange={(e) => patch({ disabled: e.target.checked }, t('admin.saved'))} /> {t('admin.disabled')}
          </label>
        )}
      </div>
      {resetLink && <OneTimeLink url={resetLink} help={t('admin.resetLinkReady', { name: account.username })} />}
      <Notice message={action.message} />
    </form>
  )
}
