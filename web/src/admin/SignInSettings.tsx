import { useEffect, useState, type FormEvent } from 'react'
import { t } from '../i18n'
import { api } from '../tools/api'
import { Notice, Section, useAction, useLoad } from '../tools/ui'

const ROLES = ['admin', 'user', 'requester', 'guest'] as const
type RoleGroups = Partial<Record<(typeof ROLES)[number], string>>
interface AuthSettings {
  passwordLogin: boolean
  sessionDays: number
  kidsMaxAge: number
  callbackUrl: string
  oidc: {
    enabled: boolean
    issuer: string
    clientId: string
    clientSecret: string
    scopes: string
    buttonLabel: string
    usernameClaim: string
    groupsClaim: string
    roleGroups: RoleGroups
    autoCreate: boolean
    requireGroup: boolean
  }
  proxy: { enabled: boolean; header: string; groupsHeader: string; trustedProxies: string[]; roleGroups: RoleGroups; autoCreate: boolean }
}

function RoleGroupFields({ value, onChange }: { value: RoleGroups; onChange: (v: RoleGroups) => void }) {
  return (
    <fieldset>
      <legend>{t('admin.roleGroups')}</legend>
      {ROLES.map((r) => (
        <label key={r}>
          {t(`role.${r}` as never)}
          <input value={value[r] ?? ''} onChange={(e) => onChange({ ...value, [r]: e.target.value })} />
        </label>
      ))}
    </fieldset>
  )
}

/** How people sign in: passwords, single sign-on, a reverse proxy, session length and the kids mode age. */
export function SignInSettings() {
  const { data, reload } = useLoad(() => api<AuthSettings>('/admin/auth'))
  const [form, setForm] = useState<AuthSettings | null>(null)
  const [trusted, setTrusted] = useState('')
  const action = useAction()
  useEffect(() => {
    if (data) {
      setForm(data)
      setTrusted(data.proxy.trustedProxies.join(', '))
    }
  }, [data])
  if (!form) return null
  const oidc = (patch: Partial<AuthSettings['oidc']>) => setForm({ ...form, oidc: { ...form.oidc, ...patch } })
  const proxy = (patch: Partial<AuthSettings['proxy']>) => setForm({ ...form, proxy: { ...form.proxy, ...patch } })
  const save = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      const { callbackUrl: _ignored, ...rest } = form
      void _ignored
      await api('/admin/auth', 'PUT', {
        ...rest,
        proxy: {
          ...form.proxy,
          trustedProxies: trusted
            .split(',')
            .map((x) => x.trim())
            .filter(Boolean)
        }
      })
      reload()
      return t('admin.saved')
    })
  }
  const check = (label: string, checked: boolean, set: (v: boolean) => void) => (
    <label className="check">
      <input type="checkbox" checked={checked} onChange={(e) => set(e.target.checked)} /> {label}
    </label>
  )
  return (
    <Section title={t('admin.signIn')}>
      <p className="muted">{t('admin.signInHelp')}</p>
      <form className="admin-form" onSubmit={save}>
        {check(t('admin.passwordLogin'), form.passwordLogin, (v) => setForm({ ...form, passwordLogin: v }))}
        <label>
          {t('admin.sessionDays')}
          <input type="number" min={1} max={3650} value={form.sessionDays} onChange={(e) => setForm({ ...form, sessionDays: Number(e.target.value) })} />
        </label>
        <label>
          {t('admin.kidsMaxAge')}
          <input type="number" min={0} max={21} value={form.kidsMaxAge} onChange={(e) => setForm({ ...form, kidsMaxAge: Number(e.target.value) })} />
        </label>

        <h3>{t('admin.sso')}</h3>
        {check(t('admin.ssoEnabled'), form.oidc.enabled, (v) => oidc({ enabled: v }))}
        <p className="muted">{t('admin.ssoCallback', { url: data!.callbackUrl })}</p>
        <label>
          {t('admin.ssoIssuer')}
          <input type="url" value={form.oidc.issuer} onChange={(e) => oidc({ issuer: e.target.value })} placeholder="https://" />
        </label>
        <label>
          {t('admin.ssoClientId')}
          <input value={form.oidc.clientId} onChange={(e) => oidc({ clientId: e.target.value })} autoComplete="off" />
        </label>
        <label>
          {t('admin.ssoClientSecret')}
          <input type="password" value={form.oidc.clientSecret} onChange={(e) => oidc({ clientSecret: e.target.value })} autoComplete="off" />
        </label>
        <label>
          {t('admin.ssoScopes')}
          <input value={form.oidc.scopes} onChange={(e) => oidc({ scopes: e.target.value })} />
        </label>
        <label>
          {t('admin.ssoButton')}
          <input value={form.oidc.buttonLabel} onChange={(e) => oidc({ buttonLabel: e.target.value })} />
        </label>
        <label>
          {t('admin.ssoUsernameClaim')}
          <input value={form.oidc.usernameClaim} onChange={(e) => oidc({ usernameClaim: e.target.value })} />
        </label>
        <label>
          {t('admin.ssoGroupsClaim')}
          <input value={form.oidc.groupsClaim} onChange={(e) => oidc({ groupsClaim: e.target.value })} />
        </label>
        {check(t('admin.ssoAutoCreate'), form.oidc.autoCreate, (v) => oidc({ autoCreate: v }))}
        {check(t('admin.ssoRequireGroup'), form.oidc.requireGroup, (v) => oidc({ requireGroup: v }))}
        <RoleGroupFields value={form.oidc.roleGroups} onChange={(v) => oidc({ roleGroups: v })} />

        <h3>{t('admin.proxy')}</h3>
        <p className="muted">{t('admin.proxyHelp')}</p>
        {check(t('admin.proxyEnabled'), form.proxy.enabled, (v) => proxy({ enabled: v }))}
        <label>
          {t('admin.proxyHeader')}
          <input value={form.proxy.header} onChange={(e) => proxy({ header: e.target.value })} />
        </label>
        <label>
          {t('admin.proxyGroupsHeader')}
          <input value={form.proxy.groupsHeader} onChange={(e) => proxy({ groupsHeader: e.target.value })} />
        </label>
        <label>
          {t('admin.proxyTrusted')}
          <input value={trusted} onChange={(e) => setTrusted(e.target.value)} />
        </label>
        {check(t('admin.proxyAutoCreate'), form.proxy.autoCreate, (v) => proxy({ autoCreate: v }))}
        <RoleGroupFields value={form.proxy.roleGroups} onChange={(v) => proxy({ roleGroups: v })} />

        <button className="primary" disabled={action.busy}>
          {t('common.save')}
        </button>
      </form>
      <Notice message={action.message} />
    </Section>
  )
}
