import { Setting } from '../model/index.js'
import { decrypt, encrypt, MASK } from '../acquisition/secrets.js'

export const ROLES = ['admin', 'user', 'requester', 'guest'] as const
export type Role = (typeof ROLES)[number]

/** Which provider group gives which role. The first role whose group a person is in wins, admin first. */
export type RoleGroups = Partial<Record<Role, string>>

export interface OidcConfig {
  enabled: boolean
  /** The provider's issuer URL; its discovery document is at <issuer>/.well-known/openid-configuration. */
  issuer: string
  clientId: string
  /** Stored encrypted. */
  clientSecret: string
  scopes: string
  /** Text on the sign-in button. */
  buttonLabel: string
  /** The claim that becomes the username of a new account. */
  usernameClaim: string
  /** The claim holding the person's groups. */
  groupsClaim: string
  roleGroups: RoleGroups
  /** Make an account the first time someone signs in. */
  autoCreate: boolean
  /** Turn away people who are in none of the groups in roleGroups. */
  requireGroup: boolean
}

export interface ProxyConfig {
  enabled: boolean
  /** The header the reverse proxy puts the signed-in username in. */
  header: string
  /** The header holding the person's groups, comma separated. */
  groupsHeader: string
  /** Addresses or ranges (CIDR) of the proxies allowed to send the header. */
  trustedProxies: string[]
  roleGroups: RoleGroups
  autoCreate: boolean
}

/** Sign-in with a name and password kept in a directory (LDAP or Active Directory). */
export interface LdapConfig {
  enabled: boolean
  /** ldap://host or ldaps://host, with a port where it isn't the usual one. */
  url: string
  /** Switch a plain ldap:// connection to an encrypted one before anything is sent. */
  startTls: boolean
  /** Whether the directory's certificate must be one this server trusts. */
  checkCertificate: boolean
  /** The account that looks people up; empty to look them up without one. */
  bindDn: string
  /** Stored encrypted. */
  bindPassword: string
  /** Where in the directory people are looked for. */
  baseDn: string
  /** Finds one person; {username} is what they typed. */
  userFilter: string
  usernameAttribute: string
  emailAttribute: string
  /** The attribute of a person that lists their groups. */
  groupsAttribute: string
  /** Where groups are looked for, in directories that keep the members with the group. Empty for none. */
  groupBaseDn: string
  /** Finds a person's groups; {dn} is their full name in the directory, {username} their short one. */
  groupFilter: string
  roleGroups: RoleGroups
  autoCreate: boolean
  requireGroup: boolean
}

export interface AuthConfig {
  /** Password sign-in for everyone. When off, only admins can sign in with a password. */
  passwordLogin: boolean
  /** Days a session lasts without being used. */
  sessionDays: number
  /** The highest age rating shown in kids mode. */
  kidsMaxAge: number
  oidc: OidcConfig
  proxy: ProxyConfig
  ldap: LdapConfig
}

export const DEFAULT_AUTH_CONFIG: AuthConfig = {
  passwordLogin: true,
  sessionDays: 90,
  kidsMaxAge: 12,
  oidc: {
    enabled: false,
    issuer: '',
    clientId: '',
    clientSecret: '',
    scopes: 'openid profile email groups',
    buttonLabel: 'Sign in with single sign-on',
    usernameClaim: 'preferred_username',
    groupsClaim: 'groups',
    roleGroups: {},
    autoCreate: true,
    requireGroup: false
  },
  proxy: { enabled: false, header: 'Remote-User', groupsHeader: 'Remote-Groups', trustedProxies: [], roleGroups: {}, autoCreate: false },
  ldap: {
    enabled: false,
    url: '',
    startTls: false,
    checkCertificate: true,
    bindDn: '',
    bindPassword: '',
    baseDn: '',
    userFilter: '(&(objectClass=person)(uid={username}))',
    usernameAttribute: 'uid',
    emailAttribute: 'mail',
    groupsAttribute: 'memberOf',
    groupBaseDn: '',
    groupFilter: '(|(member={dn})(uniqueMember={dn})(memberUid={username}))',
    roleGroups: {},
    autoCreate: true,
    requireGroup: false
  }
}

const KEY = 'auth'
let cached: AuthConfig | null = null

export function resetAuthConfigCache() {
  cached = null
}

export async function getAuthConfig(): Promise<AuthConfig> {
  if (cached) return cached
  const row = await Setting.findByPk(KEY)
  let stored: Partial<AuthConfig>
  try {
    stored = JSON.parse((row?.get('value') as string) || '{}')
  } catch {
    stored = {}
  }
  cached = {
    ...DEFAULT_AUTH_CONFIG,
    ...stored,
    oidc: { ...DEFAULT_AUTH_CONFIG.oidc, ...(stored.oidc ?? {}) },
    proxy: { ...DEFAULT_AUTH_CONFIG.proxy, ...(stored.proxy ?? {}) },
    ldap: { ...DEFAULT_AUTH_CONFIG.ldap, ...(stored.ldap ?? {}) }
  }
  return cached
}

export async function oidcClientSecret(cfg: OidcConfig): Promise<string> {
  return cfg.clientSecret ? decrypt(cfg.clientSecret) : ''
}

/** The settings as the Admin page shows them, with the secrets masked. */
export async function publicAuthConfig() {
  const cfg = await getAuthConfig()
  return { ...cfg, oidc: { ...cfg.oidc, clientSecret: cfg.oidc.clientSecret ? MASK : '' }, ldap: { ...cfg.ldap, bindPassword: cfg.ldap.bindPassword ? MASK : '' } }
}

const str = (v: unknown, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined)
const bool = (v: unknown) => (typeof v === 'boolean' ? v : undefined)

function cleanRoleGroups(v: unknown): RoleGroups | undefined {
  if (v === undefined) return undefined
  if (!v || typeof v !== 'object') throw new Error('roleGroups must map roles to group names')
  const out: RoleGroups = {}
  for (const role of ROLES) {
    const g = str((v as Record<string, unknown>)[role], 200)
    if (g) out[role] = g
  }
  return out
}

function checkRange(entry: string) {
  const [addr, bits] = entry.split('/')
  const isV4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(addr)
  const isV6 = !isV4 && addr.includes(':')
  if (!isV4 && !isV6) throw new Error(`${entry} isn't an IP address or range`)
  if (bits !== undefined && (!/^\d+$/.test(bits) || Number(bits) > (isV4 ? 32 : 128))) throw new Error(`${entry} has a bad range size`)
}

/** Applies changes from the Admin page. A masked or missing secret keeps the stored one. */
export async function saveAuthConfig(input: unknown): Promise<AuthConfig> {
  const body = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const cur = await getAuthConfig()
  const next: AuthConfig = { ...cur, oidc: { ...cur.oidc }, proxy: { ...cur.proxy }, ldap: { ...cur.ldap } }
  if (bool(body.passwordLogin) !== undefined) next.passwordLogin = body.passwordLogin as boolean
  if (body.sessionDays !== undefined) {
    const d = Number(body.sessionDays)
    if (!Number.isInteger(d) || d < 1 || d > 3650) throw new Error('Sessions must last between 1 and 3650 days')
    next.sessionDays = d
  }
  if (body.kidsMaxAge !== undefined) {
    const a = Number(body.kidsMaxAge)
    if (!Number.isInteger(a) || a < 0 || a > 21) throw new Error('The kids mode age must be between 0 and 21')
    next.kidsMaxAge = a
  }
  const o = (body.oidc ?? {}) as Record<string, unknown>
  for (const k of ['issuer', 'clientId', 'scopes', 'buttonLabel', 'usernameClaim', 'groupsClaim'] as const) {
    const v = str(o[k])
    if (v !== undefined) next.oidc[k] = v
  }
  for (const k of ['enabled', 'autoCreate', 'requireGroup'] as const) if (bool(o[k]) !== undefined) next.oidc[k] = o[k] as boolean
  const rg = cleanRoleGroups(o.roleGroups)
  if (rg) next.oidc.roleGroups = rg
  if (typeof o.clientSecret === 'string' && o.clientSecret !== MASK) next.oidc.clientSecret = o.clientSecret ? await encrypt(o.clientSecret) : ''
  if (next.oidc.enabled) {
    if (!/^https?:\/\/\S+$/.test(next.oidc.issuer)) throw new Error('Give the issuer URL of your sign-on provider')
    if (!next.oidc.clientId) throw new Error('Give the client ID from your sign-on provider')
    if (!next.oidc.scopes.split(/\s+/).includes('openid')) throw new Error('The scopes must include openid')
  }

  const p = (body.proxy ?? {}) as Record<string, unknown>
  for (const k of ['header', 'groupsHeader'] as const) {
    const v = str(p[k], 100)
    if (v !== undefined) next.proxy[k] = v
  }
  for (const k of ['enabled', 'autoCreate'] as const) if (bool(p[k]) !== undefined) next.proxy[k] = p[k] as boolean
  const prg = cleanRoleGroups(p.roleGroups)
  if (prg) next.proxy.roleGroups = prg
  if (p.trustedProxies !== undefined) {
    if (!Array.isArray(p.trustedProxies)) throw new Error('trustedProxies must be a list of addresses')
    const list = [...new Set(p.trustedProxies.map((x) => String(x).trim()).filter(Boolean))]
    list.forEach(checkRange)
    next.proxy.trustedProxies = list
  }
  if (next.proxy.enabled) {
    if (!/^[A-Za-z0-9-]+$/.test(next.proxy.header)) throw new Error('Give the name of the header your proxy sends')
    if (!next.proxy.trustedProxies.length) throw new Error('List the address of your reverse proxy, so no one else can send the header')
  }

  const l = (body.ldap ?? {}) as Record<string, unknown>
  for (const k of ['url', 'bindDn', 'baseDn', 'userFilter', 'usernameAttribute', 'emailAttribute', 'groupsAttribute', 'groupBaseDn', 'groupFilter'] as const) {
    const v = str(l[k], 1000)
    if (v !== undefined) next.ldap[k] = v
  }
  for (const k of ['enabled', 'startTls', 'checkCertificate', 'autoCreate', 'requireGroup'] as const) if (bool(l[k]) !== undefined) next.ldap[k] = l[k] as boolean
  const lrg = cleanRoleGroups(l.roleGroups)
  if (lrg) next.ldap.roleGroups = lrg
  if (typeof l.bindPassword === 'string' && l.bindPassword !== MASK) next.ldap.bindPassword = l.bindPassword ? await encrypt(l.bindPassword) : ''
  // The stored password belongs to the directory it was given for; another address doesn't get it.
  else if (next.ldap.bindPassword && next.ldap.url !== cur.ldap.url) throw new Error("Type the reading account's password again, since the address of the directory changed")
  if (next.ldap.enabled) {
    if (!/^ldaps?:\/\/[^\s/]+\/?$/.test(next.ldap.url)) throw new Error('Give the address of your directory, such as ldaps://directory.example.com')
    if (!next.ldap.baseDn) throw new Error('Say where in the directory people are, such as ou=people,dc=example,dc=com')
    if (!next.ldap.userFilter.includes('{username}')) throw new Error('The filter that finds a person must contain {username}')
    if (!/^[\w;.-]+$/.test(next.ldap.usernameAttribute)) throw new Error('Name the attribute that holds the username')
  }
  await Setting.upsert({ key: KEY, value: JSON.stringify(next) })
  cached = next
  return next
}

/** The role a set of groups gives, or null when none of the mapped groups match. */
export function roleFromGroups(groups: string[], map: RoleGroups): Role | null {
  const have = new Set(groups.map((g) => g.toLowerCase()))
  for (const role of ROLES) {
    const g = map[role]
    if (g && have.has(g.toLowerCase())) return role
  }
  return null
}

export const hasRoleGroups = (map: RoleGroups) => ROLES.some((r) => !!map[r])
