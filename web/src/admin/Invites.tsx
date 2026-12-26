import { useState, type FormEvent } from 'react'
import { t, type StringKey } from '../i18n'
import { api } from '../tools/api'
import { Notice, Section, useAction, useLoad } from '../tools/ui'
import { OneTimeLink } from './OneTimeLink'

interface Invite {
  id: string
  role: string
  note: string | null
  createdBy: string | null
  expiresAt: string
  usedAt: string | null
  usedBy: string | null
}

/** Links that let someone make their own account, with the role and libraries an admin chose. */
export function Invites() {
  const { data, reload } = useLoad(() => api<{ invites: Invite[] }>('/admin/invites'))
  const libraries = useLoad(() => api<{ libraries: { id: string; name: string }[] }>('/admin/libraries'))
  const action = useAction()
  const [role, setRole] = useState('user')
  const [all, setAll] = useState(true)
  const [libs, setLibs] = useState<string[]>([])
  const [days, setDays] = useState('7')
  const [note, setNote] = useState('')
  const [link, setLink] = useState<string | null>(null)

  const make = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      setLink(null)
      const made = await api<{ url: string }>('/admin/invites', 'POST', { role, note, days: Number(days), access: { allLibraries: all, libraryIds: libs } })
      setLink(made.url)
      setNote('')
      reload()
    })
  }
  const state = (i: Invite) => {
    if (i.usedAt) return t('admin.inviteUsed', { name: i.usedBy ?? '' })
    return t(new Date(i.expiresAt) < new Date() ? 'admin.inviteExpired' : 'admin.inviteOpen', { when: new Date(i.expiresAt).toLocaleString() })
  }

  return (
    <Section title={t('admin.invites')}>
      <p className="muted">{t('admin.invitesHelp')}</p>
      <form className="admin-form" onSubmit={make}>
        <label>
          {t('admin.role')}
          <select value={role} onChange={(e) => setRole(e.target.value)}>
            {['admin', 'user', 'requester', 'guest'].map((r) => (
              <option key={r} value={r}>
                {t(`role.${r}` as StringKey)}
              </option>
            ))}
          </select>
        </label>
        {role !== 'admin' && (
          <fieldset>
            <legend>{t('admin.libraries')}</legend>
            <label className="check">
              <input type="radio" name="invite-libraries" checked={all} onChange={() => setAll(true)} /> {t('admin.allLibraries')}
            </label>
            <label className="check">
              <input type="radio" name="invite-libraries" checked={!all} onChange={() => setAll(false)} /> {t('admin.someLibraries')}
            </label>
            {!all &&
              libraries.data?.libraries.map((l) => (
                <label key={l.id} className="check indent">
                  <input type="checkbox" checked={libs.includes(l.id)} onChange={(e) => setLibs(e.target.checked ? [...libs, l.id] : libs.filter((x) => x !== l.id))} /> {l.name}
                </label>
              ))}
          </fieldset>
        )}
        <label>
          {t('admin.inviteDays')}
          <input type="number" min={1} max={90} value={days} onChange={(e) => setDays(e.target.value)} required />
        </label>
        <label>
          {t('admin.inviteNote')}
          <input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
        </label>
        <button className="primary" disabled={action.busy}>
          {t('admin.inviteMake')}
        </button>
      </form>
      {link && <OneTimeLink url={link} help={t('admin.inviteReady')} />}
      <Notice message={action.message} />
      <ul className="admin-list invite-list">
        {data?.invites.map((i) => (
          <li key={i.id}>
            <div>
              <strong>{i.note || t(`role.${i.role}` as StringKey)}</strong>
              <div className="muted">
                {t(`role.${i.role}` as StringKey)} · {state(i)}
              </div>
            </div>
            <button
              disabled={action.busy}
              aria-label={t('admin.inviteRemoveOf', { name: i.note || t(`role.${i.role}` as StringKey) })}
              onClick={() =>
                void action.run(async () => {
                  await api(`/admin/invites/${i.id}`, 'DELETE')
                  setLink(null)
                  reload()
                })
              }
            >
              {t(i.usedAt ? 'admin.remove' : 'admin.inviteWithdraw')}
            </button>
          </li>
        ))}
      </ul>
    </Section>
  )
}
