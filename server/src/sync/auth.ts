import type { NextFunction, Request, Response } from 'express'
import { checkPassword, userFromToken } from '../auth/index.js'
import { Device, User } from '../model/index.js'
import { deviceFromToken, sha256 } from './devices.js'

declare module 'express-serve-static-core' {
  interface Request {
    device?: Device
  }
}

// Password checks are slow on purpose; e-readers ask for many pages in a row, so a good
// check is remembered for a few minutes.
const remembered = new Map<string, { userId: string; until: number }>()
const REMEMBER_MS = 5 * 60_000

export function forgetRememberedLogins() {
  remembered.clear()
}

async function basicUser(header: string): Promise<User | null> {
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
  if (hit && hit.until > Date.now()) return User.findByPk(hit.userId)
  const user = await User.findOne({ where: { username } })
  if (!user || !(await checkPassword(user, password)) || !user.get('passwordHash')) return null
  if (remembered.size > 1000) remembered.clear()
  remembered.set(key, { userId: user.get('id') as string, until: Date.now() + REMEMBER_MS })
  return user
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
        if (!device || !user) return void res.status(401).send('Unknown device link')
        req.device = device
        req.user = user
        return next()
      }
      const header = req.headers.authorization ?? ''
      let user: User | null = null
      if (header.startsWith('Basic ')) user = await basicUser(header)
      else if (header.startsWith('Bearer ')) user = await userFromToken(header.slice(7))
      if (!user) {
        res.setHeader('WWW-Authenticate', 'Basic realm="Biblionox", charset="UTF-8"')
        return void res.status(401).send('Sign in with your Biblionox user name and password')
      }
      req.user = user
      next()
    } catch (err) {
      next(err)
    }
  }
}
