import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import { Client, type Entry } from 'ldapts'
import { decrypt } from '../acquisition/secrets.js'
import { inTurn } from '../jobs/turns.js'
import { User, UserIdentity } from '../model/index.js'
import { getAuthConfig, hasRoleGroups, roleFromGroups, type LdapConfig, type Role } from './config.js'

// Sign-in with a name and password kept in a directory (LDAP or Active Directory).
//
// The server looks the person up with its own reading account, then tries to sign in to the
// directory as them with the password they gave. The password is never stored here.

export const LDAP_PROVIDER = 'ldap'
const TIMEOUT_MS = 8000
/** Ids that stay the same when someone is renamed or moved, by kind of directory. */
const ID_ATTRIBUTES = ['entryUUID', 'objectGUID', 'nsUniqueId', 'ipaUniqueID']

export interface DirectoryPerson {
  dn: string
  /** An id that outlives a rename, or the entry's own name where the directory has none. */
  subject: string
  username: string
  email?: string
  /** Full names and short (CN) names of the groups the person is in. */
  groups: string[]
  role: Role | null
}

const refuse = (message: string, status = 403) => Object.assign(new Error(message), { status })
const unreachable = () => refuse("The directory that checks passwords didn't answer. Try again in a while.", 503)

/** Text made safe to stand in a search filter (RFC 4515). */
export const filterText = (s: string) =>
  [...Buffer.from(s, 'utf8')].map((b) => (b < 0x20 || b > 0x7e || b === 0x2a || b === 0x28 || b === 0x29 || b === 0x5c ? `\\${b.toString(16).padStart(2, '0')}` : String.fromCharCode(b))).join('')

const fill = (filter: string, values: Record<string, string>) => filter.replace(/\{(\w+)\}/g, (whole, k: string) => (k in values ? filterText(values[k]) : whole))

/** The values of an attribute, whatever case the directory answers its name in. */
function valuesOf(entry: Entry, name: string): (string | Buffer)[] {
  const key = Object.keys(entry).find((k) => k.toLowerCase() === name.toLowerCase())
  const v = key ? entry[key] : undefined
  return v === undefined ? [] : Array.isArray(v) ? v : [v]
}
const textOf = (entry: Entry, name: string) => valuesOf(entry, name).map((v) => v.toString().trim()).find(Boolean)

/** The first part of a full name: `Readers` from `cn=Readers,ou=groups,dc=example,dc=com`. */
export function shortName(dn: string): string {
  const m = /^[^=,]+=((?:\\.|[^,\\+])*)/.exec(dn)
  return m ? m[1].replace(/\\([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))).replace(/\\(.)/g, '$1').trim() : dn
}

function connect(cfg: LdapConfig): Client {
  return new Client({ url: cfg.url, timeout: TIMEOUT_MS, connectTimeout: TIMEOUT_MS, ...(cfg.url.startsWith('ldaps:') ? { tlsOptions: { rejectUnauthorized: cfg.checkCertificate } } : {}) })
}

async function secured(cfg: LdapConfig, client: Client) {
  const host = new URL(cfg.url).hostname.replace(/^\[|\]$/g, '')
  if (cfg.startTls && cfg.url.startsWith('ldap:')) await client.startTLS({ rejectUnauthorized: cfg.checkCertificate, ...(isIP(host) ? {} : { servername: host }) })
}

async function asReader(cfg: LdapConfig, client: Client) {
  await secured(cfg, client)
  if (cfg.bindDn) await client.bind(cfg.bindDn, cfg.bindPassword ? await decrypt(cfg.bindPassword) : '')
}

/** Finds a person by the name they sign in with. Null when there is none, or more than one. */
async function find(cfg: LdapConfig, client: Client, username: string): Promise<DirectoryPerson | null> {
  const { searchEntries } = await client.search(cfg.baseDn, {
    scope: 'sub',
    filter: fill(cfg.userFilter, { username }),
    sizeLimit: 2,
    attributes: [...new Set([...ID_ATTRIBUTES, cfg.usernameAttribute, cfg.emailAttribute, cfg.groupsAttribute].filter(Boolean))],
    explicitBufferAttributes: ['objectGUID']
  })
  if (searchEntries.length !== 1) {
    if (searchEntries.length) console.warn('The directory has more than one entry for a name someone tried to sign in with; make the user filter narrower')
    return null
  }
  const entry = searchEntries[0]
  const id = ID_ATTRIBUTES.map((a) => valuesOf(entry, a)[0]).find((v) => v?.length)
  const subject = id === undefined ? entry.dn.toLowerCase() : Buffer.isBuffer(id) ? id.toString('hex') : id
  const groupDns = cfg.groupsAttribute ? valuesOf(entry, cfg.groupsAttribute).map(String) : []
  if (cfg.groupBaseDn) {
    const found = await client.search(cfg.groupBaseDn, { scope: 'sub', filter: fill(cfg.groupFilter, { dn: entry.dn, username: textOf(entry, cfg.usernameAttribute) ?? username }), attributes: ['cn'] })
    groupDns.push(...found.searchEntries.map((g) => g.dn))
  }
  const groups = [...new Set(groupDns.flatMap((g) => [g, shortName(g)]))]
  return {
    dn: entry.dn,
    subject: subject.length <= 200 ? subject : createHash('sha256').update(subject).digest('hex'),
    username: textOf(entry, cfg.usernameAttribute) ?? username,
    email: textOf(entry, cfg.emailAttribute),
    groups,
    role: hasRoleGroups(cfg.roleGroups) ? roleFromGroups(groups, cfg.roleGroups) : null
  }
}

const close = (client: Client) => client.unbind().catch(() => undefined)

/** For the Admin page: whether the settings work, and what the directory says about a person. */
export async function tryDirectory(username?: string): Promise<{ person: DirectoryPerson | null }> {
  const cfg = (await getAuthConfig()).ldap
  if (!cfg.url || !cfg.baseDn) throw refuse('Save the address of your directory first', 400)
  const client = connect(cfg)
  try {
    await asReader(cfg, client)
    if (username) return { person: await find(cfg, client, username) }
    await client.search(cfg.baseDn, { scope: 'base', attributes: ['objectClass'] })
    return { person: null }
  } catch (err) {
    throw refuse(`The directory answered: ${(err as Error).message || (err as Error).name}`, 400)
  } finally {
    await close(client)
  }
}

/** Checks a name and password at the directory. Null for a wrong one; throws when it can't be asked. */
export async function checkDirectory(username: string, password: string): Promise<DirectoryPerson | null> {
  const cfg = (await getAuthConfig()).ldap
  // A directory takes an empty password as "nobody in particular" and says yes, so it never gets one.
  if (!cfg.enabled || !username.trim() || !password) return null
  const client = connect(cfg)
  let person: DirectoryPerson | null
  try {
    await asReader(cfg, client)
    person = await find(cfg, client, username.trim())
  } catch (err) {
    console.error('Could not look someone up in the directory', err)
    throw unreachable()
  } finally {
    await close(client)
  }
  if (!person) return null
  // A connection of its own, so the reading account's rights never mix with the person's.
  const own = connect(cfg)
  try {
    await secured(cfg, own)
    await own.bind(person.dn, password)
    return person
  } catch (err) {
    // An answer from the directory carries a result code; anything else means it was cut off.
    if (typeof (err as { code?: unknown }).code === 'number') return null
    console.error('The directory stopped answering while checking a password', err)
    throw unreachable()
  } finally {
    await close(own)
  }
}

/** Signs someone in with their directory password. Null when it's wrong. */
export async function directorySignIn(username: string, password: string): Promise<User | null> {
  const person = await checkDirectory(username, password)
  if (!person) return null
  const cfg = (await getAuthConfig()).ldap
  if (cfg.requireGroup && hasRoleGroups(cfg.roleGroups) && !person.role) throw refuse("Your directory account isn't in a group that may use this server")
  // Two first sign-ins at the same moment make one account.
  return inTurn(`ldap:${person.subject}`, async () => {
    let identity = await UserIdentity.findOne({ where: { provider: LDAP_PROVIDER, subject: person.subject } })
    let user = identity ? await User.findByPk(identity.get('userId') as string) : null
    if (!user) {
      if (!cfg.autoCreate) throw refuse('There is no account here for you yet. Ask an admin to make one, then link it from your account page.')
      const name = person.username.replace(/[^\w.@-]/g, '').slice(0, 90) || 'user'
      // An existing account is never taken over because the name matches.
      if (await User.findOne({ where: { username: name } })) throw refuse(`There is already an account called ${name} here. Sign in to it with its own password, then link your directory account from the Account page.`)
      user = await User.create({ username: name, role: person.role ?? 'user' })
      identity = await UserIdentity.create({ userId: user.get('id'), provider: LDAP_PROVIDER, subject: person.subject, email: person.email, createdAt: new Date() })
    } else if (person.role && person.role !== user.get('role')) {
      await user.update({ role: person.role })
    }
    await identity!.update({ lastLoginAt: new Date(), email: person.email ?? identity!.get('email') })
    return user
  })
}

/** Links a directory account to someone who is signed in already. Null when the password is wrong. */
export async function linkDirectory(userId: string, username: string, password: string): Promise<boolean> {
  const person = await checkDirectory(username, password)
  if (!person) return false
  return inTurn(`ldap:${person.subject}`, async () => {
    const identity = await UserIdentity.findOne({ where: { provider: LDAP_PROVIDER, subject: person.subject } })
    if (identity && identity.get('userId') !== userId) throw refuse('That directory account is already linked to someone else', 409)
    if (!identity) await UserIdentity.create({ userId, provider: LDAP_PROVIDER, subject: person.subject, email: person.email ?? person.username, createdAt: new Date(), lastLoginAt: new Date() })
    return true
  })
}
