import { createHash, randomBytes } from 'node:crypto'
import type { Request, Response } from 'express'
import { Op } from 'sequelize'
import { AuthSession, KnownDevice, type User } from '../model/index.js'
import { say } from '../i18n/index.js'
import { publish } from '../notify/index.js'
import { startSession, type SessionContext } from './index.js'

// Tells people when their account is used from somewhere new. A browser is known by a random mark
// it keeps in a cookie. The mark lets nobody in: it only says "this browser was here before".

const COOKIE = 'biblionox_device'
/** Browsers cap cookies at 400 days; each sign-in starts the count again. */
const KEEP_SECONDS = 400 * 86_400
/** Devices kept for each person; the ones unused for longest go first. */
const MOST = 100

const hash = (mark: string) => createHash('sha256').update(mark).digest('hex')

function markOf(req: Request): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [name, value] = part.trim().split('=')
    if (name === COOKIE && /^[\w-]{43}$/.test(value ?? '')) return value
  }
  return null
}

/** Starts a session for someone who just proved who they are, and tells them when the browser or app is new. */
export async function signInFrom(res: Response, user: User, ctx: SessionContext & { req: Request }): Promise<string> {
  const { token, session } = await startSession(user.get('id') as string, ctx)
  // Signing in must not fail over this.
  await notice(ctx.req, res, user, session).catch((err) => console.error('Could not check whether this device is new', err))
  return token
}

async function notice(req: Request, res: Response, user: User, session: AuthSession) {
  const userId = user.get('id') as string
  const client = session.get('client') as string | null
  const ip = session.get('ip') as string | null
  const now = new Date()
  const had = markOf(req)
  const mark = had ?? randomBytes(32).toString('base64url')
  res.append('Set-Cookie', `${COOKIE}=${mark}; Path=/; Max-Age=${KEEP_SECONDS}; HttpOnly; SameSite=Lax${req.secure ? '; Secure' : ''}`)

  const markHash = hash(mark)
  const known = had ? await KnownDevice.findOne({ where: { userId, markHash } }) : null
  if (known) return void (await known.update({ client, ip, lastSeenAt: now }))

  // Apps that keep no cookies, and sign-ins from before devices were remembered: the same app at
  // the same address counts as known. Anywhere else can't be told from a stranger's.
  const same = { userId, client, ip }
  const seen = (await KnownDevice.count({ where: same })) > 0 || (await AuthSession.count({ where: { ...same, id: { [Op.ne]: session.get('id') as string } } })) > 0
  // The very first sign-in of an account is new by nature.
  const first = !seen && !(await KnownDevice.count({ where: { userId } })) && !(await AuthSession.count({ where: { userId, id: { [Op.ne]: session.get('id') as string } } }))

  // A few are kept for the same app and address (two browsers on one computer), not one for every
  // sign-in of an app that never sends its cookie back.
  if (had || (await KnownDevice.count({ where: same })) < 5) await KnownDevice.create({ userId, markHash, client, ip, createdAt: now, lastSeenAt: now })
  const extra = await KnownDevice.findAll({ where: { userId }, order: [['lastSeenAt', 'DESC']], offset: MOST, limit: 50, attributes: ['id'] })
  if (extra.length) await KnownDevice.destroy({ where: { id: extra.map((d) => d.get('id') as string) } })
  if (seen || first) return

  const app = client ?? say('an unknown app')
  const username = user.get('username') as string
  // Not waited for: a slow channel shouldn't hold up signing in.
  void publish({
    event: 'account.sign-in',
    title: say('New sign-in to your account: {app}', { app }),
    body: ip ? say("{username} signed in from {app} at {ip}. If this wasn't you, sign it out and change your password.", { username, app, ip }) : say("{username} signed in from {app}. If this wasn't you, sign it out and change your password.", { username, app }),
    level: 'warning',
    link: `#/account/session/${session.get('id')}`,
    userIds: [userId]
  }).catch((err) => console.error('Could not tell about a new sign-in', err))
}
