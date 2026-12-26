import express, { type Request, type Response, type Router } from 'express'
import { accessFor } from '../auth/access.js'
import { getAuthConfig } from '../auth/config.js'
import { authenticate, checkPassword, hasTwoFactor, issueToken, readTicket, signTicket, type SessionContext } from '../auth/index.js'
import { finishCallback, startSignOn, takeHandoff } from '../auth/oidc.js'
import { finishSigningIn, passkeySite, passkeysHere, startSigningIn } from '../auth/passkeys.js'
import { proxyUser } from '../auth/proxy.js'
import { clearFailures, recordFailure, retryAfter } from '../auth/rate-limit.js'
import { checkSecondFactor } from '../auth/second-factor.js'
import { AuthSession, User } from '../model/index.js'
import { publicUrl, wrap } from './util.js'

/** The signed-in person as the apps keep it. */
export async function sessionUserJson(user: User) {
  const a = await accessFor(user)
  return {
    id: user.get('id'),
    username: user.get('username'),
    role: user.get('role'),
    canDownload: a.canDownload,
    kidsMode: a.kidsMode,
    twoFactor: hasTwoFactor(user)
  }
}

const WRONG = 'Wrong username or password'

function tooMany(res: Response, seconds: number) {
  res.setHeader('Retry-After', String(seconds))
  res.status(429).json({ error: `Too many tries. Wait ${Math.ceil(seconds / 60)} minutes and try again.` })
}

async function signedIn(res: Response, user: User, ctx: SessionContext) {
  res.json({ token: await issueToken(user.get('id') as string, ctx), user: await sessionUserJson(user) })
}

/** The phone app's own address scheme; the only place besides the web app a sign-on may return to. */
const APP_RETURN = /^biblionox:\/\/[\w/-]*$/

/** Signing in and out: passwords, two-step codes, single sign-on and a trusted proxy. */
export function authRouter(): Router {
  const r = express.Router()
  r.use(express.json({ limit: '64kb' }))

  // What the sign-in screen offers.
  r.get(
    '/auth/methods',
    wrap(async (req, res) => {
      const cfg = await getAuthConfig()
      res.json({
        password: cfg.passwordLogin,
        sso: cfg.oidc.enabled ? { label: cfg.oidc.buttonLabel } : null,
        proxy: cfg.proxy.enabled && !!(await proxyUser(req)),
        passkey: await passkeysHere(passkeySite(publicUrl(req)))
      })
    })
  )

  r.post(
    '/login',
    wrap(async (req, res) => {
      const { username, password, client } = (req.body ?? {}) as { username?: string; password?: string; client?: string }
      const account = String(username ?? '')
      const wait = retryAfter(req, account)
      if (wait) return tooMany(res, wait)
      const user = account ? await User.findOne({ where: { username: account } }) : null
      // Accounts with no password (made by single sign-on or a proxy) can't sign in this way.
      const ok = await checkPassword(user, password ?? '')
      if (!ok || !user || user.get('disabled')) {
        recordFailure(req, account)
        return void res.status(401).json({ error: WRONG })
      }
      if (!(await getAuthConfig()).passwordLogin && user.get('role') !== 'admin') {
        return void res.status(403).json({ error: 'Sign in with single sign-on' })
      }
      if (hasTwoFactor(user)) {
        // The password alone doesn't wipe the count: the code step keeps its own, so someone who
        // knows the password can't reset it by signing in again between guesses at the code.
        const ticket = await signTicket({ sub: user.get('id'), purpose: 'two-factor', client: typeof client === 'string' ? client.slice(0, 200) : undefined }, 5 * 60)
        return void res.json({ twoFactor: true, ticket })
      }
      clearFailures(account)
      await signedIn(res, user, { method: 'password', req, client: typeof client === 'string' ? client : undefined })
    })
  )

  // The second step: a code from the authenticator app, or a recovery code.
  r.post(
    '/login/two-factor',
    wrap(async (req, res) => {
      const { ticket, code } = (req.body ?? {}) as { ticket?: string; code?: string }
      const claims = ticket ? await readTicket(ticket, 'two-factor') : null
      if (!claims) return void res.status(401).json({ error: 'That took too long. Sign in again.', code: 'expired' })
      const user = await User.findByPk(claims.sub as string)
      if (!user || user.get('disabled')) return void res.status(401).json({ error: 'Sign in again', code: 'expired' })
      const account = `${user.get('username')}#code`
      const wait = retryAfter(req, account)
      if (wait) return tooMany(res, wait)
      const used = await checkSecondFactor(user, String(code ?? ''))
      if (!used) {
        recordFailure(req, account)
        return void res.status(401).json({ error: "That code didn't work" })
      }
      clearFailures(account)
      clearFailures(user.get('username') as string)
      await signedIn(res, user, { method: 'two-factor', req, client: claims.client as string | undefined })
    })
  )

  // A passkey: a challenge for the device to sign, then its answer.
  r.post(
    '/auth/passkey/start',
    wrap(async (req, res) => {
      res.json(await startSigningIn(passkeySite(publicUrl(req))))
    })
  )
  r.post(
    '/auth/passkey/finish',
    wrap(async (req, res) => {
      const { response, client } = (req.body ?? {}) as { response?: unknown; client?: unknown }
      const user = await finishSigningIn(passkeySite(publicUrl(req)), response)
      if (!user) return void res.status(401).json({ error: "That passkey didn't work here" })
      if (!(await getAuthConfig()).passwordLogin && user.get('role') !== 'admin') return void res.status(403).json({ error: 'Sign in with single sign-on' })
      await signedIn(res, user, { method: 'passkey', req, client: typeof client === 'string' ? client.slice(0, 200) : undefined })
    })
  )

  // Single sign-on. With a token, links the provider account to the signed-in person instead.
  r.post(
    '/auth/oidc/start',
    wrap(async (req, res) => {
      const { returnTo, link } = (req.body ?? {}) as { returnTo?: string; link?: boolean }
      if (returnTo && !APP_RETURN.test(returnTo)) throw new Error('Unknown return address')
      let linkUserId: string | undefined
      if (link) {
        const who = await authenticate(req)
        if (!who) return void res.status(401).json({ error: 'Sign in first' })
        linkUserId = who.user.get('id') as string
      }
      res.json(await startSignOn(publicUrl(req), { linkUserId, returnTo: returnTo || (link ? '/#/account' : '/'), app: !!returnTo }))
    })
  )

  r.get('/auth/oidc/callback', async (req: Request, res: Response) => {
    const here = new URL(req.originalUrl, publicUrl(req))
    const back = (to: string, params: Record<string, string>) => {
      const [path, hash] = to.split('#')
      const sep = path.includes('?') ? '&' : '?'
      res.redirect(303, `${path}${sep}${new URLSearchParams(params)}${hash ? `#${hash}` : ''}`)
    }
    try {
      const result = await finishCallback(publicUrl(req), here)
      if (result.linked) return back(result.returnTo, { ssoLinked: '1' })
      back(result.returnTo, { sso: result.code! })
    } catch (err) {
      const returnTo = (err as { returnTo?: string }).returnTo ?? '/'
      back(returnTo, { ssoError: (err as Error).message.slice(0, 300) })
    }
  })

  r.post(
    '/auth/oidc/finish',
    wrap(async (req, res) => {
      const { code, proof } = (req.body ?? {}) as { code?: unknown; proof?: unknown }
      const userId = takeHandoff(String(code ?? ''), String(proof ?? ''))
      const user = userId ? await User.findByPk(userId) : null
      if (!user || user.get('disabled')) return void res.status(401).json({ error: 'That sign-in expired. Try again.' })
      await signedIn(res, user, { method: 'sso', req, client: typeof req.body?.client === 'string' ? req.body.client.slice(0, 80) : undefined })
    })
  )

  // Behind a reverse proxy that signs people in: turns its header into a session for the apps.
  r.post(
    '/auth/proxy',
    wrap(async (req, res) => {
      const user = await proxyUser(req)
      if (!user) return void res.status(401).json({ error: 'The proxy did not say who you are' })
      await signedIn(res, user, { method: 'proxy', req })
    })
  )

  r.post(
    '/logout',
    wrap(async (req, res) => {
      const who = await authenticate(req)
      if (who?.session) await AuthSession.update({ revokedAt: new Date() }, { where: { id: who.session.get('id') } })
      res.status(204).end()
    })
  )

  return r
}
