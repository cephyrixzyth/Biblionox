import type { NextFunction, Request, RequestHandler, Response } from 'express'
import { authenticateToken, requestToken, type Authenticated } from '../auth/index.js'
import { basicUser, TooManyTries } from '../sync/auth.js'
import { APP_NAME } from '../meta.js'
import { outsideSettings, type OutsideApi } from './settings.js'

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

export interface OutsideAuthOptions {
  /** Which switch in Admin turns this API off. */
  api: OutsideApi
  /** Accept HTTP Basic (user name with a password or an API key), and ask for it when nothing is sent. */
  basic?: boolean
  /** A query parameter that may carry the API key, for apps that can't set headers. */
  queryKey?: string
  /** Requests that only read although they aren't GET (a search sent as POST, say). */
  readsOnly?: (req: Request) => boolean
  /** What to send with a 401 in place of a plain "Bearer", so an app can find out how to sign in. */
  challenge?: (req: Request) => string
  /** How to say no in the shape the app expects. */
  refuse?: (res: Response, status: number, message: string) => void
}

async function basicSignIn(req: Request, header: string): Promise<Authenticated | null> {
  const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8')
  const i = decoded.indexOf(':')
  const password = i < 1 ? '' : decoded.slice(i + 1)
  // An API key as the password keeps what the key is limited to (read-only, its expiry).
  if (password.startsWith('bnx_')) {
    const who = await authenticateToken(password)
    return who?.apiKey && who.user.get('username') === decoded.slice(0, i) ? who : null
  }
  const user = await basicUser(req, header)
  return user ? { user } : null
}

/**
 * Signs in an app made for another server. The same accounts, API keys and limits as everywhere
 * else: a turned-off account or a revoked key gets nothing, a read-only key can't change
 * anything, and people with two-step sign-in use an API key. Only what the app itself sends
 * counts: a sign-in passed along by a reverse proxy is for people in a browser, and taking it
 * here would let any web page they visit act through these addresses.
 */
export function outsideAuth(options: OutsideAuthOptions): RequestHandler {
  const refuse = options.refuse ?? ((res, status, message) => void res.status(status).json({ error: message }))
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!(await outsideSettings())[options.api]) return refuse(res, 404, 'This way in is turned off on this server')
      const queryKey = options.queryKey ? req.query[options.queryKey] : undefined
      if (typeof queryKey === 'string' && queryKey && !req.headers['x-api-key']) req.headers['x-api-key'] = queryKey
      const header = req.headers.authorization ?? ''
      const who = options.basic && header.startsWith('Basic ') ? await basicSignIn(req, header) : await authenticateToken(requestToken(req), options.api)
      if (!who) {
        res.setHeader('WWW-Authenticate', options.basic ? `Basic realm="${APP_NAME}", charset="UTF-8"` : (options.challenge?.(req) ?? 'Bearer'))
        return refuse(res, 401, 'Sign in with an API key from your account page')
      }
      if (who.apiKey?.get('readOnly') && !READ_METHODS.has(req.method) && !options.readsOnly?.(req)) return refuse(res, 403, 'This API key can only read')
      req.user = who.user
      req.authSession = who.session
      req.apiKey = who.apiKey
      next()
    } catch (err) {
      if (err instanceof TooManyTries) {
        res.setHeader('Retry-After', String(err.wait))
        return refuse(res, 429, 'Too many tries. Wait a few minutes.')
      }
      next(err)
    }
  }
}
