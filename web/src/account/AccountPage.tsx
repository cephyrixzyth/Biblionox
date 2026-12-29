import type { SessionUser } from '@biblionox/api-client'
import { browserSupportsWebAuthn, startRegistration } from '@simplewebauthn/browser'
import { useEffect, useState, type FormEvent } from 'react'
import { confirmRemove } from '../components/ask'
import { useApp } from '../context'
import { ways } from '../lib/waysText'
import { t, type StringKey } from '../i18n'
import { api } from '../tools/api'
import { OwnCopy } from './OwnCopy'
import { Notice, Section, useAction, useLoad } from '../tools/ui'

interface AccountInfo extends SessionUser {
  hasPassword: boolean
  email: string | null
  mailedResets: boolean
  recoveryCodesLeft: number
  kidsPin: boolean
  identities: { id: string; provider: string; email: string | null; createdAt: string; lastLoginAt: string | null }[]
}
interface SessionRow {
  id: string
  method: string
  client: string | null
  ip: string | null
  createdAt: string
  lastSeenAt: string
  current: boolean
}
interface KeyRow {
  id: string
  name: string
  prefix: string
  readOnly: boolean
  expiresAt: string | null
  lastUsedAt: string | null
}

const when = (d: string | null) => (d ? new Date(d).toLocaleString() : '')

/** Asks for the password (or a code, for accounts without one) before a change to how someone signs in. */
function ConfirmField({ info, value, onChange }: { info: AccountInfo; value: string; onChange: (v: string) => void }) {
  if (!info.hasPassword && !info.twoFactor) return null
  return (
    <label>
      {info.hasPassword ? t('account.confirmWith') : t('account.confirmWithCode')}
      <input
        type={info.hasPassword ? 'password' : 'text'}
        autoComplete={info.hasPassword ? 'current-password' : 'one-time-code'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        required
      />
    </label>
  )
}
const proof = (info: AccountInfo, value: string) => (info.hasPassword ? { password: value } : { code: value })

/** Each person's own sign-in settings: password, two-step sign-in, sessions, API keys, sign-on and kids mode. */
export function AccountPage({ session }: { session?: string }) {
  const { user } = useApp()
  const { data: info, reload } = useLoad(() => api<AccountInfo>('/account'))
  if (!info) return null
  return (
    <>
      <p>{t('account.signedInAs', { name: user.username, role: t(`role.${user.role}` as StringKey) })}</p>
      {session && <NewSignIn id={session} />}
      <Password info={info} />
      {info.hasPassword && <ResetAddress info={info} reload={reload} />}
      <TwoFactor info={info} reload={reload} />
      <Passkeys info={info} />
      <Sessions />
      <ApiKeys info={info} />
      <Assistants />
      <SignOn info={info} reload={reload} />
      <KidsMode />
      <OwnCopy />
    </>
  )
}

/** What a notification about a new sign-in opens: which one it was, and a way to end it. */
function NewSignIn({ id }: { id: string }) {
  const { data, reload } = useLoad(() => api<{ sessions: SessionRow[] }>('/account/sessions'))
  const action = useAction()
  if (!data) return null
  const s = data.sessions.find((x) => x.id === id)
  return (
    <Section title={t('account.newSignIn')}>
      {!s && <p role="status">{t('account.newSignInEnded')}</p>}
      {s && (
        <>
          <p>
            <strong>{s.client ?? t('account.unknownClient')}</strong>{' '}
            <span className="muted">
              {t('account.signedInWith', { method: t(`method.${s.method}` as StringKey), when: when(s.createdAt) })}
              {s.ip ? ` · ${s.ip}` : ''}
            </span>
          </p>
          {s.current ? (
            <p>{t('account.newSignInHere')}</p>
          ) : (
            <>
              <p>{t('account.newSignInHelp')}</p>
              <button
                className="danger"
                disabled={action.busy}
                onClick={() =>
                  void action.run(async () => {
                    await api(`/account/sessions/${s.id}`, 'DELETE')
                    reload()
                  })
                }
              >
                {t('account.newSignInEnd')}
              </button>
            </>
          )}
        </>
      )}
      <Notice message={action.message} />
    </Section>
  )
}

function Password({ info }: { info: AccountInfo }) {
  const action = useAction()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  if (!info.hasPassword)
    return (
      <Section title={t('account.password')}>
        <p className="muted">{t('account.noPassword')}</p>
      </Section>
    )
  const save = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      await api('/account/password', 'POST', { password: current, newPassword: next })
      setCurrent('')
      setNext('')
      return t('account.passwordChanged')
    })
  }
  return (
    <Section title={t('account.password')}>
      <form className="admin-form" onSubmit={save}>
        <label>
          {t('account.currentPassword')}
          <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
        </label>
        <label>
          {t('account.newPassword')}
          <input type="password" autoComplete="new-password" minLength={8} value={next} onChange={(e) => setNext(e.target.value)} required />
        </label>
        <button className="primary" disabled={action.busy}>
          {t('account.changePassword')}
        </button>
      </form>
      <Notice message={action.message} />
    </Section>
  )
}

/** Where a link to choose a new password goes when this one is forgotten. */
function ResetAddress({ info, reload }: { info: AccountInfo; reload: () => void }) {
  const action = useAction()
  const [email, setEmail] = useState(info.email ?? '')
  const [password, setPassword] = useState('')
  const save = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      await api('/account/email', 'PUT', { email, password })
      setPassword('')
      reload()
      return t('admin.saved')
    })
  }
  return (
    <Section title={t('account.email')}>
      <p className="muted">{t(info.mailedResets ? 'account.emailHelp' : 'account.emailNoMail')}</p>
      <form className="admin-form" onSubmit={save}>
        <label>
          {t('account.emailAddress')}
          <input type="email" autoComplete="email" maxLength={255} value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <ConfirmField info={info} value={password} onChange={setPassword} />
        <button className="primary" disabled={action.busy}>
          {t('common.save')}
        </button>
      </form>
      <Notice message={action.message} />
    </Section>
  )
}

function RecoveryCodes({ codes }: { codes: string[] }) {
  return (
    <div className="recovery-codes">
      <p>{t('account.recoveryCodes')}</p>
      <ul>
        {codes.map((c) => (
          <li key={c}>
            <code>{c}</code>
          </li>
        ))}
      </ul>
    </div>
  )
}

function TwoFactor({ info, reload }: { info: AccountInfo; reload: () => void }) {
  const action = useAction()
  const [confirm, setConfirm] = useState('')
  const [setup, setSetup] = useState<{ secret: string; qrSvg: string } | null>(null)
  const [code, setCode] = useState('')
  const [codes, setCodes] = useState<string[] | null>(null)

  const start = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      setSetup(await api<{ secret: string; qrSvg: string }>('/account/two-factor/setup', 'POST', proof(info, confirm)))
      setConfirm('')
    })
  }
  const enable = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      const res = await api<{ recoveryCodes: string[] }>('/account/two-factor/enable', 'POST', { code })
      setCodes(res.recoveryCodes)
      setSetup(null)
      setCode('')
      reload()
    })
  }
  const disable = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      await api('/account/two-factor/disable', 'POST', proof(info, confirm))
      setConfirm('')
      setCodes(null)
      reload()
      return t('account.twoFactorDisabled')
    })
  }
  const renew = () =>
    action.run(async () => {
      const res = await api<{ recoveryCodes: string[] }>('/account/two-factor/recovery-codes', 'POST', proof(info, confirm))
      setCodes(res.recoveryCodes)
      setConfirm('')
      reload()
    })

  return (
    <Section title={t('account.twoFactor')}>
      <p>{info.twoFactor ? t('account.twoFactorOn', { left: String(info.recoveryCodesLeft) }) : t('account.twoFactorOff')}</p>
      {codes && <RecoveryCodes codes={codes} />}
      {!info.twoFactor && !setup && (
        <form className="admin-form" onSubmit={start}>
          <ConfirmField info={info} value={confirm} onChange={setConfirm} />
          <button className="primary" disabled={action.busy}>
            {t('account.twoFactorStart')}
          </button>
        </form>
      )}
      {setup && (
        <form className="admin-form" onSubmit={enable}>
          <p>{t('account.twoFactorScan')}</p>
          {/* The server makes this SVG from the otpauth link; it holds no script. */}
          <div className="qr" role="img" aria-label={t('account.qrLabel')} dangerouslySetInnerHTML={{ __html: setup.qrSvg }} />
          <p>
            {t('account.twoFactorKey')}: <code className="secret">{setup.secret.replace(/(.{4})/g, '$1 ').trim()}</code>
          </p>
          <label>
            {t('login.code')}
            <input autoComplete="one-time-code" inputMode="numeric" pattern="[0-9 ]*" value={code} onChange={(e) => setCode(e.target.value)} required />
          </label>
          <button className="primary" disabled={action.busy}>
            {t('account.twoFactorEnable')}
          </button>
        </form>
      )}
      {info.twoFactor && (
        <form className="admin-form" onSubmit={disable}>
          <ConfirmField info={info} value={confirm} onChange={setConfirm} />
          <div className="row">
            <button type="button" disabled={action.busy || !confirm} onClick={renew}>
              {t('account.recoveryNew')}
            </button>
            <button className="danger" disabled={action.busy}>
              {t('account.twoFactorDisable')}
            </button>
          </div>
        </form>
      )}
      {info.twoFactor && <p className="muted">{t('account.legacyApps')}</p>}
      <Notice message={action.message} />
    </Section>
  )
}

interface PasskeyRow {
  id: string
  name: string
  site: string
  createdAt: string
  lastUsedAt: string | null
}

function Passkeys({ info }: { info: AccountInfo }) {
  const { data, reload } = useLoad(() => api<{ possible: boolean; passkeys: PasskeyRow[] }>('/account/passkeys'))
  const action = useAction()
  const [name, setName] = useState('')
  const [confirm, setConfirm] = useState('')
  if (!data) return null
  const possible = data.possible && browserSupportsWebAuthn()
  const add = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      const optionsJSON = await api<Parameters<typeof startRegistration>[0]['optionsJSON']>('/account/passkeys/start', 'POST', proof(info, confirm))
      const response = await startRegistration({ optionsJSON }).catch((err: Error) => {
        // The browser's own words are for developers.
        if (err.name === 'InvalidStateError') throw new Error(t('account.passkeyHave'))
        if (err.name === 'NotAllowedError' || err.name === 'AbortError') throw new Error(t('account.passkeyStopped'))
        throw err
      })
      await api('/account/passkeys', 'POST', { response, name })
      setName('')
      setConfirm('')
      reload()
      return t('account.passkeyAdded')
    })
  }
  return (
    <Section title={t('account.passkeys')}>
      <p className="muted">{t('account.passkeysHelp')}</p>
      {data.passkeys.length === 0 && possible && <p>{t('account.passkeysNone')}</p>}
      <ul className="session-list">
        {data.passkeys.map((p) => (
          <li key={p.id}>
            <strong>{p.name}</strong> {t('account.passkeySite', { site: p.site })}
            <br />
            <span className="muted">{p.lastUsedAt ? t('account.lastSeen', { when: when(p.lastUsedAt) }) : t('account.keyUnused')}</span>
            <button
              className="danger"
              aria-label={t('account.passkeyRemove', { name: p.name })}
              disabled={action.busy}
              onClick={() =>
                action.run(async () => {
                  await api(`/account/passkeys/${p.id}`, 'DELETE')
                  reload()
                })
              }
            >
              {t('account.keyRemove')}
            </button>
          </li>
        ))}
      </ul>
      {possible ? (
        <form className="admin-form" onSubmit={add}>
          <label>
            {t('account.passkeyName')}
            <input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} required />
          </label>
          <ConfirmField info={info} value={confirm} onChange={setConfirm} />
          <button className="primary" disabled={action.busy}>
            {t('account.passkeyAdd')}
          </button>
        </form>
      ) : (
        <p>{t('account.passkeysCannot')}</p>
      )}
      <Notice message={action.message} />
    </Section>
  )
}

function Sessions() {
  const { signOut } = useApp()
  const { data, reload } = useLoad(() => api<{ sessions: SessionRow[] }>('/account/sessions'))
  const action = useAction()
  return (
    <Section title={t('account.sessions')}>
      <p className="muted">{t('account.sessionsHelp')}</p>
      <ul className="session-list">
        {data?.sessions.map((s) => (
          <li key={s.id}>
            <strong>{s.current ? t('account.thisSession') : (s.client ?? t('account.unknownClient'))}</strong>
            {s.current && s.client ? ` (${s.client})` : ''}
            <br />
            <span className="muted">
              {t('account.signedInWith', { method: t(`method.${s.method}` as StringKey), when: when(s.createdAt) })}
              {' · '}
              {t('account.lastSeen', { when: when(s.lastSeenAt) })}
              {s.ip ? ` · ${s.ip}` : ''}
            </span>
            {!s.current && (
              <button
                disabled={action.busy}
                onClick={() =>
                  action.run(async () => {
                    await api(`/account/sessions/${s.id}`, 'DELETE')
                    reload()
                  })
                }
              >
                {t('account.signOutSession')}
              </button>
            )}
          </li>
        ))}
      </ul>
      <div className="row">
        <button
          disabled={action.busy}
          onClick={() =>
            action.run(async () => {
              const res = await api<{ sessions: number }>('/account/sessions/sign-out-everywhere', 'POST', {})
              reload()
              return t('account.signedOutOthers', { count: res.sessions })
            })
          }
        >
          {t('account.signOutOthers')}
        </button>
        <button
          className="danger"
          disabled={action.busy}
          onClick={async () => {
            if (!(await confirmRemove(t('account.signOutAllConfirm'), t('account.signOutAll')))) return
            void action.run(async () => {
              await api('/account/sessions/sign-out-everywhere', 'POST', { everything: true })
              signOut()
            })
          }}
        >
          {t('account.signOutAll')}
        </button>
      </div>
      <Notice message={action.message} />
    </Section>
  )
}

function ApiKeys({ info }: { info: AccountInfo }) {
  const { data, reload } = useLoad(() => api<{ apiKeys: KeyRow[] }>('/account/api-keys'))
  const action = useAction()
  const [name, setName] = useState('')
  const [days, setDays] = useState('')
  const [readOnly, setReadOnly] = useState(false)
  const [confirm, setConfirm] = useState('')
  const [made, setMade] = useState<string | null>(null)
  const create = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      const res = await api<{ key: string }>('/account/api-keys', 'POST', { name, readOnly, expiresInDays: days ? Number(days) : null, ...proof(info, confirm) })
      setMade(res.key)
      setName('')
      setDays('')
      setConfirm('')
      reload()
    })
  }
  return (
    <Section title={t('account.apiKeys')}>
      <p className="muted">{t('account.apiKeysHelp')}</p>
      {made && (
        <p className="tools-notice" role="status">
          {t('account.keyShown')} <code className="secret">{made}</code>
        </p>
      )}
      {data && !data.apiKeys.length && <p>{t('account.noKeys')}</p>}
      <ul className="session-list">
        {data?.apiKeys.map((k) => (
          <li key={k.id}>
            <strong>{k.name}</strong> <code>{k.prefix}…</code>
            {k.readOnly ? ` · ${t('account.keyReadOnly')}` : ''}
            <br />
            <span className="muted">
              {k.expiresAt ? t('account.keyExpiresOn', { when: when(k.expiresAt) }) : t('account.keyNever')}
              {' · '}
              {k.lastUsedAt ? t('account.lastSeen', { when: when(k.lastUsedAt) }) : t('account.keyUnused')}
            </span>
            <button
              className="danger"
              disabled={action.busy}
              onClick={() =>
                action.run(async () => {
                  await api(`/account/api-keys/${k.id}`, 'DELETE')
                  reload()
                })
              }
            >
              {t('account.keyRemove')}
            </button>
          </li>
        ))}
      </ul>
      <form className="admin-form" onSubmit={create}>
        <label>
          {t('account.keyName')}
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required />
        </label>
        <label>
          {t('account.keyExpires')}
          <input type="number" min={1} max={3650} value={days} onChange={(e) => setDays(e.target.value)} />
        </label>
        <label className="check">
          <input type="checkbox" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} /> {t('account.keyReadOnly')}
        </label>
        <ConfirmField info={info} value={confirm} onChange={setConfirm} />
        <button className="primary" disabled={action.busy}>
          {t('account.keyCreate')}
        </button>
      </form>
      <Notice message={action.message} />
    </Section>
  )
}

interface AssistantRow {
  id: string
  name: string
  site: string | null
  readOnly: boolean
  createdAt: string
  lastUsedAt: string
}

/** AI assistants the person let in by signing in from the assistant, each of which they can remove. */
function Assistants() {
  const { data, reload } = useLoad(() => api<{ assistants: AssistantRow[] }>('/account/assistants'))
  const action = useAction()
  return (
    <Section title={t('account.assistants')}>
      <p className="muted">{t('account.assistantsHelp')}</p>
      {data && !data.assistants.length && <p>{t('account.noAssistants')}</p>}
      <ul className="session-list">
        {data?.assistants.map((a) => (
          <li key={a.id}>
            <strong>{a.name}</strong>
            {a.site ? ` · ${a.site}` : ''}
            {a.readOnly ? ` · ${t('account.keyReadOnly')}` : ''}
            <br />
            <span className="muted">
              {t('account.assistantSince', { when: when(a.createdAt) })}
              {' · '}
              {t('account.lastSeen', { when: when(a.lastUsedAt) })}
            </span>
            <button
              className="danger"
              disabled={action.busy}
              onClick={() =>
                action.run(async () => {
                  await api(`/account/assistants/${a.id}`, 'DELETE')
                  reload()
                })
              }
            >
              {t('account.keyRemove')}
            </button>
          </li>
        ))}
      </ul>
      <Notice message={action.message} />
    </Section>
  )
}

function SignOn({ info, reload }: { info: AccountInfo; reload: () => void }) {
  const { client } = useApp()
  const action = useAction()
  const [offered, setOffered] = useState(false)
  const [directory, setDirectory] = useState(false)
  useEffect(() => {
    client.signInMethods().then((m) => {
      setOffered(!!m.sso)
      setDirectory(!!m.directory)
    }, () => undefined)
    // Back from linking at the provider.
    const params = new URLSearchParams(window.location.search)
    if (params.get('ssoLinked') || params.get('ssoError')) {
      action.setMessage(params.get('ssoError') ? { text: t('login.ssoError', { message: params.get('ssoError')! }), error: true } : { text: t('account.signOnDone') })
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.hash}`)
    }
  }, [client])
  if (!offered && !directory && !info.identities.length) return null
  const sso = info.identities.some((i) => i.provider === 'oidc')
  const linked = info.identities.some((i) => i.provider === 'ldap')
  return (
    <Section title={t('account.signOn')}>
      <p className="muted">{t('account.signOnHelp')}</p>
      <ul className="session-list">
        {info.identities.map((i) => (
          <li key={i.id}>
            {i.email ?? i.provider} {i.provider === 'ldap' && <span className="badge">{ways('ldap.badge')}</span>} <span className="muted">{t('account.signOnLinked', { when: when(i.createdAt) })}</span>
            <button
              disabled={action.busy}
              onClick={() =>
                action.run(async () => {
                  await api(`/account/identities/${i.id}`, 'DELETE')
                  reload()
                })
              }
            >
              {t('account.signOnUnlink')}
            </button>
          </li>
        ))}
      </ul>
      {offered && !sso && (
        <button disabled={action.busy} onClick={() => action.run(async () => window.location.assign((await client.startSignOn({ link: true })).url))}>
          {t('account.signOnLink')}
        </button>
      )}
      {directory && !linked && (
        <form
          className="admin-form"
          onSubmit={(e) => {
            e.preventDefault()
            const form = e.currentTarget
            const fields = new FormData(form)
            void action.run(async () => {
              await api('/account/directory', 'POST', { username: fields.get('username'), password: fields.get('password') })
              form.reset()
              reload()
              return ways('ldap.linked')
            })
          }}
        >
          <p className="muted">{ways('ldap.linkHelp')}</p>
          <label>
            {ways('ldap.linkName')}
            <input name="username" required autoComplete="off" />
          </label>
          <label>
            {ways('ldap.linkPassword')}
            <input name="password" type="password" required autoComplete="off" />
          </label>
          <button disabled={action.busy}>{ways('ldap.link')}</button>
        </form>
      )}
      <Notice message={action.message} />
    </Section>
  )
}

function KidsMode() {
  const { updateUser } = useApp()
  const action = useAction()
  const [pin, setPin] = useState('')
  const on = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      updateUser?.(await api<SessionUser>('/account/kids-mode', 'POST', { on: true, pin: pin || undefined }))
      setPin('')
    })
  }
  return (
    <Section title={t('account.kids')}>
      <p className="muted">{t('account.kidsHelp')}</p>
      <form className="admin-form" onSubmit={on}>
        <label>
          {t('account.kidsPin')}
          <input type="password" inputMode="numeric" pattern="[0-9]{4,8}" autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value)} />
        </label>
        <button className="primary" disabled={action.busy}>
          {t('account.kidsOn')}
        </button>
      </form>
      <Notice message={action.message} />
    </Section>
  )
}
