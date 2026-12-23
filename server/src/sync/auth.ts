import type { NextFunction, Request, Response } from 'express'
import { requestAccess } from '../auth/access.js'
import { userFromToken } from '../auth/index.js'
import { legacySignIn } from '../auth/legacy.js'
import { clearFailures, recordFailure, retryAfter } from '../auth/rate-limit.js'
import { Device, User } from '../model/index.js'
import { deviceFromToken, sha256 } from './devices.js'

declare module 'express-serve-static-core' {
  interface Request {
    device?: Device
  }
}

// Password checks are slow on purpose; e-readers ask for many pages in a row, so a good
// check is remembered for a few minutes.
const remembered = new Map<string, { userId: string; until: number; hash: string }>()
const REMEMBER_MS = 5 * 60_000

export function forgetRememberedLogins() {
  remembered.clear()
}

export class TooManyTries extends Error {
  constructor(readonly wait: number) {
    super('Too many tries')
  }
}

/** Who an HTTP Basic header signs in, with the sign-in page's limit on wrong tries. */
export async function basicUser(req: Request, header: string): Promise<User | null> {
  let decoded: string
  try {
    decoded = Buffer.from(header.slice(6), 'base64').toString('utf8')
  } catch {
    return null
  }
  const i = decoded.indexOf(':')
  if (i < 1) return null
  const username = decoded.slice(0, i)
  const password = decoded.slice(i + 1)
  const key = sha256(`${username}\0${password}`)
  const hit = remembered.get(key)
  if (hit && hit.until > Date.now()) {
    const u = await User.findByPk(hit.userId)
    // A changed password ends the remembered check too.
    if (u && !u.get('disabled') && String(u.get('passwordHash') ?? '') === hit.hash) return u
    remembered.delete(key)
  }
  // The same limit as the sign-in page, so a reader address can't be used to guess passwords.
  const wait = retryAfter(req, username)
  if (wait) throw new TooManyTries(wait)
  const user = await legacySignIn(username, password)
  if (!user) {
    recordFailure(req, username)
    return null
  }
  clearFailures(username)
  if (remembered.size > 1000) remembered.clear()
  remembered.set(key, { userId: user.get('id') as string, until: Date.now() + REMEMBER_MS, hash: String(user.get('passwordHash') ?? '') })
  return user
}

/** E-reader sync is downloading, so it needs download permission. Also works out the person's access once. */
async function gate(req: Request, res: Response, next: NextFunction) {
  const access = await requestAccess(req)
  if (!access.canDownload) return void res.status(403).send('Downloads are turned off for this account')
  next()
}

/**
 * Signs in a reader app by HTTP Basic (user name and password), a Bearer token, or a device
 * token in the URL (for readers that can't send credentials). Asks for Basic when none fits.
 */
export function readerAuth(kind: 'opds' | 'kobo') {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const token = typeof req.params.deviceToken === 'string' ? req.params.deviceToken : undefined
      if (token !== undefined) {
        const device = await deviceFromToken(token, kind)
        const user = device ? await User.findByPk(device.get('userId') as string) : null
        if (!device || !user || user.get('disabled')) return void res.status(401).send('Unknown device link')
        req.device = device
        req.user = user
        return gate(req, res, next)
      }
      const header = req.headers.authorization ?? ''
      let user: User | null = null
      if (header.startsWith('Basic ')) user = await basicUser(req, header)
      else if (header.startsWith('Bearer ')) user = await userFromToken(header.slice(7))
      if (!user) {
        res.setHeader('WWW-Authenticate', 'Basic realm="Biblionox", charset="UTF-8"')
        return void res.status(401).send('Sign in with your Biblionox user name and password')
      }
      req.user = user
      await gate(req, res, next)
    } catch (err) {
      if (err instanceof TooManyTries) return void res.status(429).setHeader('Retry-After', String(err.wait)).send('Too many tries. Wait a few minutes.')
      next(err)
    }
  }
}
