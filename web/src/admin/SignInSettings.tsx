import { useEffect, useState, type FormEvent } from 'react'
import { t } from '../i18n'
import { ways } from '../lib/waysText'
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
  ldap: {
    enabled: boolean
    url: string
    startTls: boolean
    checkCertificate: boolean
    bindDn: string
    bindPassword: string
    baseDn: string
    userFilter: string
    usernameAttribute: string
    emailAttribute: string
    groupsAttribute: string
    groupBaseDn: string
    groupFilter: string
    roleGroups: RoleGroups
    autoCreate: boolean
    requireGroup: boolean
  }
}

/** Asks the directory with the saved settings, and shows what it says about someone. */
function DirectoryCheck() {
  const [username, setUsername] = useState('')
  const action = useAction()
  const check = () =>
    action.run(async () => {
      const { person } = await api<{ person: { dn: string; groups: string[]; role: string | null } | null }>('/admin/auth/directory/test', 'POST', { username })
      if (!username.trim()) return ways('ldap.checkOk')
      if (!person) return ways('ldap.checkNobody', { name: username })
      return ways('ldap.checkFound', { dn: person.dn, groups: person.groups.join(', ') || ways('ldap.checkNoGroups') })
    })
  return (
    <fieldset>
      <legend>{ways('ldap.check')}</legend>
      <p className="muted">{ways('ldap.checkHelp')}</p>
      <label>
        {ways('ldap.checkName')}
        <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" />
      </label>
      <button type="button" disabled={action.busy} onClick={() => void check()}>
        {ways('ldap.checkRun')}
      </button>
      <Notice message={action.message} />
    </fieldset>
  )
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
  const ldap = (patch: Partial<AuthSettings['ldap']>) => setForm({ ...form, ldap: { ...form.ldap, ...patch } })
  const ldapText = (key: 'baseDn' | 'bindDn' | 'userFilter' | 'usernameAttribute' | 'emailAttribute' | 'groupsAttribute' | 'groupBaseDn' | 'groupFilter', placeholder?: string) => (
    <label>
      {ways(`ldap.${key}`)}
      <input value={form.ldap[key]} onChange={(e) => ldap({ [key]: e.target.value })} placeholder={placeholder} autoComplete="off" spellCheck={false} />
    </label>
  )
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

        <h3>{ways('ldap.title')}</h3>
        <p className="muted">{ways('ldap.help')}</p>
        {check(ways('ldap.enabled'), form.ldap.enabled, (v) => ldap({ enabled: v }))}
        <label>
          {ways('ldap.url')}
          <input value={form.ldap.url} onChange={(e) => ldap({ url: e.target.value })} placeholder="ldaps://" autoComplete="off" />
        </label>
        {form.ldap.url.startsWith('ldap:') && check(ways('ldap.startTls'), form.ldap.startTls, (v) => ldap({ startTls: v }))}
        {check(ways('ldap.checkCertificate'), form.ldap.checkCertificate, (v) => ldap({ checkCertificate: v }))}
        {ldapText('bindDn', 'cn=reader,dc=example,dc=com')}
        <label>
          {ways('ldap.bindPassword')}
          <input type="password" value={form.ldap.bindPassword} onChange={(e) => ldap({ bindPassword: e.target.value })} autoComplete="new-password" />
        </label>
        {ldapText('baseDn', 'ou=people,dc=example,dc=com')}
        {ldapText('userFilter')}
        {ldapText('usernameAttribute')}
        {ldapText('emailAttribute')}
        {ldapText('groupsAttribute')}
        {ldapText('groupBaseDn', 'ou=groups,dc=example,dc=com')}
        {form.ldap.groupBaseDn && ldapText('groupFilter')}
        {check(t('admin.ssoAutoCreate'), form.ldap.autoCreate, (v) => ldap({ autoCreate: v }))}
        {check(t('admin.ssoRequireGroup'), form.ldap.requireGroup, (v) => ldap({ requireGroup: v }))}
        <RoleGroupFields value={form.ldap.roleGroups} onChange={(v) => ldap({ roleGroups: v })} />
        {data!.ldap.url && data!.ldap.baseDn && <DirectoryCheck />}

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
