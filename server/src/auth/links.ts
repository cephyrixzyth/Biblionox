import { createHash, randomBytes } from 'node:crypto'
import { Op, type Transaction } from 'sequelize'
import { record } from '../activity/log.js'
import { AccountLink, ApiKey, OAuthGrant, Passkey, User, UserIdentity } from '../model/index.js'
import { sendingEnabled, sendMail } from '../sync/send.js'
import { getAuthConfig } from './config.js'
import { hashPassword, signOutEverywhere } from './index.js'

// One-time links: a new password for someone who forgot theirs, or an account for someone invited.
// The code in a link is long and random, and only its hash is kept, so a look at the database (or
// a backup of it) gives nobody a working link.

const HOUR = 3600_000
/** A mailed link is used straight away; one an admin passes on may wait for its reader. */
const MAILED_FOR = HOUR
const PASSED_ON_FOR = 24 * HOUR
/** Unused mailed links one account can have at a time, so nobody can fill someone's mailbox. */
const MAILED_AT_ONCE = 3
export const MIN_PASSWORD = 8

const hashCode = (code: string) => createHash('sha256').update(code).digest('hex')
const bad = (message: string) => Object.assign(new Error(message), { name: 'BadInput' })
const GONE = 'This link was used already or is too old. Ask for a new one.'

export function checkNewPassword(password: unknown): asserts password is string {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) throw bad(`The password needs at least ${MIN_PASSWORD} characters`)
}

/** An email address as it is kept: trimmed and in small letters. Empty means none. */
export function cleanEmail(input: unknown): string | null {
  const email = String(input ?? '').trim().toLowerCase()
  if (!email) return null
  if (email.length > 255 || !/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(email)) throw bad('That is not an email address')
  return email
}

async function makeLink(fields: Record<string, unknown>, lastsMs: number) {
  const code = randomBytes(32).toString('base64url')
  const now = Date.now()
  const link = await AccountLink.create({ ...fields, tokenHash: hashCode(code), createdAt: new Date(now), expiresAt: new Date(now + lastsMs) })
  return { code, link }
}

/** The link a code belongs to, if it can still be used. */
export async function openLink(kind: 'reset' | 'invite', code: unknown): Promise<AccountLink | null> {
  if (typeof code !== 'string' || !/^[\w-]{40,64}$/.test(code)) return null
  return AccountLink.findOne({ where: { kind, tokenHash: hashCode(code), usedAt: null, expiresAt: { [Op.gt]: new Date() } } })
}

/** Uses a link up. Of two tries at the same moment, only one gets true. */
export async function claimLink(link: AccountLink, options: { usedBy?: string; transaction?: Transaction } = {}): Promise<boolean> {
  const [n] = await AccountLink.update({ usedAt: new Date(), usedBy: options.usedBy ?? null }, { where: { id: link.get('id'), usedAt: null, expiresAt: { [Op.gt]: new Date() } }, transaction: options.transaction })
  return n === 1
}

export const linkGone = () => Object.assign(new Error(GONE), { status: 410 })

/** Unused reset links stop working once the password or the address they went to changes. */
export async function endResetLinks(userId: string) {
  await AccountLink.destroy({ where: { kind: 'reset', userId, usedAt: null } })
}

/** Why someone can't be given a reset link, or null when they can. */
async function whyNoReset(user: User): Promise<string | null> {
  if (user.get('disabled')) return 'This account is turned off'
  if (!(await getAuthConfig()).passwordLogin && user.get('role') !== 'admin') return 'Password sign-in is off, so a new password would not help'
  if (!user.get('passwordHash') && (await UserIdentity.count({ where: { userId: user.get('id') } }))) return 'This account signs in through single sign-on. Its password is kept there'
  return null
}

/** Whether people can ask for a reset link themselves: the server can send mail, and knows its own address. */
export function mailedResets(): boolean {
  // The address in the mail comes from PUBLIC_URL only. The one a request came in on can be made
  // up by whoever sends it, and would then carry the code to them.
  return sendingEnabled() && /^https?:\/\//.test(process.env.PUBLIC_URL ?? '')
}

const linkUrl = (base: string, kind: 'reset' | 'invite', code: string) => `${base.replace(/\/+$/, '')}/#/${kind}/${code}`

/** Mails a reset link to whoever the name or address belongs to. Says nothing about what it found. */
export async function mailReset(nameOrEmail: string): Promise<void> {
  if (!mailedResets()) return
  const given = nameOrEmail.trim()
  if (!given) return
  const byName = await User.findOne({ where: { username: given } })
  const users = byName ? [byName] : given.includes('@') ? await User.findAll({ where: { email: given.toLowerCase() }, limit: 5 }) : []
  for (const user of users) {
    const email = user.get('email') as string | null
    const userId = user.get('id') as string
    // An account that never had a password isn't given one this way; an admin decides that.
    if (!email || !user.get('passwordHash') || (await whyNoReset(user))) continue
    if ((await AccountLink.count({ where: { kind: 'reset', userId, createdBy: null, usedAt: null, expiresAt: { [Op.gt]: new Date() } } })) >= MAILED_AT_ONCE) continue
    const { code, link } = await makeLink({ kind: 'reset', userId }, MAILED_FOR)
    try {
      await sendMail({
        to: email,
        subject: 'Choose a new Biblionox password',
        text: `Someone asked for a new password for ${user.get('username')}.\n\nChoose one here, within an hour:\n${linkUrl(process.env.PUBLIC_URL!, 'reset', code)}\n\nIf it wasn't you, do nothing. Your password stays as it is.\n\nSent by Biblionox.`
      })
    } catch (err) {
      await link.destroy()
      throw err
    }
  }
}

/** A reset link for an admin to pass on. */
export async function resetLinkFor(user: User, adminId: string, base: string) {
  const why = await whyNoReset(user)
  if (why) throw bad(why)
  const { code, link } = await makeLink({ kind: 'reset', userId: user.get('id'), createdBy: adminId }, PASSED_ON_FOR)
  return { url: linkUrl(base, 'reset', code), expiresAt: link.get('expiresAt') as Date }
}

/**
 * Sets the new password a reset link is for, and ends every other way in: sessions, API keys,
 * assistants and passkeys, as when an admin sets the password. Two-step sign-in stays on.
 */
export async function useReset(code: unknown, password: unknown): Promise<User> {
  const link = await openLink('reset', code)
  if (!link) throw linkGone()
  // Checked before the link is used up, so a password that is too short can be tried again.
  checkNewPassword(password)
  const user = await User.findByPk(link.get('userId') as string)
  if (!user || (await whyNoReset(user))) throw linkGone()
  const passwordHash = await hashPassword(password)
  if (!(await claimLink(link))) throw linkGone()
  await user.update({ passwordHash })
  const userId = user.get('id') as string
  await signOutEverywhere(userId)
  await ApiKey.update({ revokedAt: new Date() }, { where: { userId, revokedAt: null } })
  await OAuthGrant.update({ revokedAt: new Date(), refreshHash: null }, { where: { userId, revokedAt: null } })
  await Passkey.destroy({ where: { userId } })
  await endResetLinks(userId)
  await record('Password reset with a link', { userId, username: user.get('username') as string })
  return user
}

export interface InviteInput {
  role: string
  access: { allLibraries: boolean; libraryIds: string[] }
  note: string | null
  days: number
}

export async function makeInvite(input: InviteInput, adminId: string, base: string) {
  if (!(await getAuthConfig()).passwordLogin && input.role !== 'admin') throw bad('Password sign-in is off. Invite people through your single sign-on provider')
  const { code, link } = await makeLink({ kind: 'invite', role: input.role, access: input.access, note: input.note, createdBy: adminId }, input.days * 24 * HOUR)
  return { url: linkUrl(base, 'invite', code), link }
}

/** An invite that still stands. It ends with the admin who made it: one who was removed lets nobody in. */
export async function openInvite(code: unknown): Promise<AccountLink | null> {
  const link = await openLink('invite', code)
  if (!link) return null
  const admin = await User.findByPk(link.get('createdBy') as string)
  if (!admin || admin.get('role') !== 'admin' || admin.get('disabled')) return null
  if (!(await getAuthConfig()).passwordLogin && link.get('role') !== 'admin') return null
  return link
}
