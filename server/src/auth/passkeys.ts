import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON
} from '@simplewebauthn/server'
import { APP_NAME } from '../meta.js'
import { Passkey, User } from '../model/index.js'

/**
 * Passkeys: signing in with a phone's or computer's own screen lock, or a security key. The device
 * keeps a private key and proves it has it by signing a one-time challenge; the server only ever
 * holds the public half. A passkey asks for the person's finger, face or PIN every time, so it
 * stands in for the password and the two-step code together.
 */

const CHALLENGE_MS = 5 * 60_000
const MOST_CHALLENGES = 10_000
const PER_PERSON = 20

const refused = (message: string, status = 400) => Object.assign(new Error(message), { status })

/** Challenges handed out and not used yet. `userId` is set for one made to add a passkey. */
const challenges = new Map<string, { expires: number; userId: string | null }>()

function remember(challenge: string, userId: string | null) {
  const now = Date.now()
  for (const [c, v] of challenges) {
    // Oldest first, so the first live one ends the sweep, unless there are far too many.
    if (v.expires > now && challenges.size < MOST_CHALLENGES) break
    challenges.delete(c)
  }
  challenges.set(challenge, { expires: now + CHALLENGE_MS, userId })
}

/** Uses a challenge up. True once, for the person (or the sign-in screen) it was made for. */
function spend(challenge: string, userId: string | null): boolean {
  const c = challenges.get(challenge)
  if (!c || c.userId !== userId) return false
  challenges.delete(challenge)
  return c.expires > Date.now()
}

export interface Site {
  /** The name a passkey belongs to: the address without the port. */
  id: string
  origin: string
}

/** The site passkeys are made for, from the address people reach the server at. Null where browsers don't allow them. */
export function passkeySite(address: string): Site | null {
  const url = new URL(address)
  const host = url.hostname
  if (isIP(host.replace(/^\[|\]$/g, ''))) return null
  if (url.protocol !== 'https:' && host !== 'localhost' && !host.endsWith('.localhost')) return null
  return { id: host, origin: url.origin }
}

function needSite(site: Site | null): Site {
  if (!site) throw refused('Passkeys need Biblionox to be opened by name over https, not by a plain IP address')
  return site
}

const hashOf = (credentialId: string) => createHash('sha256').update(credentialId).digest('hex')
const transportsOf = (p: Passkey) => ((p.get('transports') as string) || '').split(',').filter(Boolean) as AuthenticatorTransport[]

/** Whether anyone could sign in here with a passkey, so the sign-in screen can offer it. */
export async function passkeysHere(site: Site | null): Promise<boolean> {
  return !!site && !!(await Passkey.findOne({ where: { site: site.id }, attributes: ['id'] }))
}

export async function startAdding(user: User, given: Site | null) {
  const site = needSite(given)
  const userId = user.get('id') as string
  const mine = await Passkey.findAll({ where: { userId } })
  if (mine.length >= PER_PERSON) throw refused(`You have ${PER_PERSON} passkeys already; remove one first`)
  const options = await generateRegistrationOptions({
    rpName: APP_NAME,
    rpID: site.id,
    userName: user.get('username') as string,
    userID: new TextEncoder().encode(userId) as Uint8Array<ArrayBuffer>,
    attestationType: 'none',
    // A device that already holds one says so, rather than making a second.
    excludeCredentials: mine.filter((p) => p.get('site') === site.id).map((p) => ({ id: p.get('credentialId') as string, transports: transportsOf(p) })),
    // Kept on the device with the account's name, so signing in needs no username.
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' }
  })
  remember(options.challenge, userId)
  return options
}

export async function finishAdding(user: User, given: Site | null, response: unknown, name: unknown): Promise<Passkey> {
  const site = needSite(given)
  const userId = user.get('id') as string
  let result: Awaited<ReturnType<typeof verifyRegistrationResponse>>
  try {
    result = await verifyRegistrationResponse({
      response: response as RegistrationResponseJSON,
      expectedChallenge: (c) => spend(c, userId),
      expectedOrigin: site.origin,
      expectedRPID: site.id,
      requireUserVerification: true
    })
  } catch (err) {
    console.warn(`A passkey could not be added: ${(err as Error).message}`)
    throw refused("That passkey didn't work. Try again.")
  }
  if (!result.verified) throw refused("That passkey didn't work. Try again.")
  const { credential } = result.registrationInfo
  const credentialHash = hashOf(credential.id)
  if (await Passkey.count({ where: { credentialHash } })) throw refused('That passkey is already in use')
  return Passkey.create({
    userId,
    name: (typeof name === 'string' ? name.trim().slice(0, 120) : '') || 'Passkey',
    credentialHash,
    credentialId: credential.id,
    publicKey: Buffer.from(credential.publicKey).toString('base64url'),
    site: site.id,
    counter: credential.counter,
    transports: (credential.transports ?? []).filter((t) => /^[a-z-]{2,20}$/.test(t)).join(',').slice(0, 200),
    createdAt: new Date()
  })
}

/** Names no accounts: the device shows the person which passkeys it holds for this site. */
export async function startSigningIn(given: Site | null) {
  const options = await generateAuthenticationOptions({ rpID: needSite(given).id, userVerification: 'required' })
  remember(options.challenge, null)
  return options
}

/** The person a passkey answers for, or null when it doesn't check out, with no word on why. */
export async function finishSigningIn(given: Site | null, response: unknown): Promise<User | null> {
  const site = needSite(given)
  const id = (response as { id?: unknown } | null)?.id
  if (typeof id !== 'string') return null
  const passkey = await Passkey.findOne({ where: { credentialHash: hashOf(id), site: site.id } })
  if (!passkey) return null
  try {
    const { verified, authenticationInfo } = await verifyAuthenticationResponse({
      response: response as AuthenticationResponseJSON,
      expectedChallenge: (c) => spend(c, null),
      expectedOrigin: site.origin,
      expectedRPID: site.id,
      requireUserVerification: true,
      credential: { id, publicKey: new Uint8Array(Buffer.from(passkey.get('publicKey') as string, 'base64url')), counter: Number(passkey.get('counter')), transports: transportsOf(passkey) }
    })
    if (!verified) return null
    await passkey.update({ counter: authenticationInfo.newCounter, lastUsedAt: new Date() })
  } catch (err) {
    console.warn(`A passkey sign-in was refused: ${(err as Error).message}`)
    return null
  }
  const user = await User.findByPk(passkey.get('userId') as string)
  return user && !user.get('disabled') ? user : null
}
