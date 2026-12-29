import express, { type Request, type Response, type Router } from 'express'
import { isChild } from '../family/limits.js'
import { accessFor } from '../auth/access.js'
import { addressKey, answerAddress } from '../auth/address.js'
import { getAuthConfig } from '../auth/config.js'
import { signInFrom } from '../auth/devices.js'
import { authenticate, checkPassword, hashPassword, hasTwoFactor, readTicket, signTicket, type SessionContext } from '../auth/index.js'
import { directorySignIn } from '../auth/ldap.js'
import { finishCallback, startSignOn, takeHandoff } from '../auth/oidc.js'
import { checkNewPassword, claimLink, linkGone, mailedResets, mailReset, openInvite, openLink, useReset } from '../auth/links.js'
import { finishSigningIn, passkeySite, passkeysHere, startSigningIn } from '../auth/passkeys.js'
import { proxyUser } from '../auth/proxy.js'
import { clearFailures, clientIp, recordFailure, retryAfter } from '../auth/rate-limit.js'
import { checkSecondFactor } from '../auth/second-factor.js'
import { record } from '../activity/log.js'
import { inTurn } from '../jobs/turns.js'
import { AuthSession, User } from '../model/index.js'
import { applyAccess } from './user-access.js'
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
    child: isChild(user),
    twoFactor: hasTwoFactor(user)
  }
}

const WRONG = 'Wrong username or password'

function tooMany(res: Response, seconds: number) {
  res.setHeader('Retry-After', String(seconds))
  res.status(429).json({ error: `Too many tries. Wait ${Math.ceil(seconds / 60)} minutes and try again.` })
}

async function signedIn(res: Response, user: User, ctx: SessionContext & { req: Request }) {
  res.json({ token: await signInFrom(res, user, ctx), user: await sessionUserJson(user) })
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
        password: cfg.passwordLogin || cfg.ldap.enabled,
        // Passwords kept in a directory work here too.
        directory: cfg.ldap.enabled,
        // Whether a forgotten password can be reset by mail; otherwise an admin makes the link.
        reset: mailedResets(),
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
      const cfg = await getAuthConfig()
      let user = account ? await User.findOne({ where: { username: account } }) : null
      // Accounts with no password (made by single sign-on or a proxy) can't sign in this way.
      let ok = await checkPassword(user, password ?? '')
      const allowed = cfg.passwordLogin || user?.get('role') === 'admin'
      let method: 'password' | 'directory' = 'password'
      // A password kept here is tried first, so an admin gets in while the directory is down.
      if (cfg.ldap.enabled && !(ok && allowed)) {
        const found = await directorySignIn(account, String(password ?? ''))
        if (found) [user, ok, method] = [found, true, 'directory']
      }
      if (!ok || !user || user.get('disabled')) {
        recordFailure(req, account)
        return void res.status(401).json({ error: WRONG })
      }
      if (method === 'password' && !allowed) {
        return void res.status(403).json({ error: 'Sign in with single sign-on' })
      }
      if (hasTwoFactor(user)) {
        // The password alone doesn't wipe the count: the code step keeps its own, so someone who
        // knows the password can't reset it by signing in again between guesses at the code.
        const ticket = await signTicket({ sub: user.get('id'), purpose: 'two-factor', client: typeof client === 'string' ? client.slice(0, 200) : undefined }, 5 * 60)
        return void res.json({ twoFactor: true, ticket })
      }
      clearFailures(account)
      await signedIn(res, user, { method, req, client: typeof client === 'string' ? client : undefined })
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

  // Asks for a link to choose a new password. The answer is the same, and comes just as fast,
  // whether or not there is such an account.
  r.post(
    '/auth/forgot',
    wrap(async (req, res) => {
      const account = String(req.body?.account ?? '').slice(0, 255)
      const key = `${account.trim()}#reset`
      const wait = retryAfter(req, key)
      if (wait) return tooMany(res, wait)
      recordFailure(req, key)
      res.status(202).json({ ok: true })
      void mailReset(account).catch((err) => console.error('Could not send a password reset mail', err))
    })
  )

  /** Counts tries at links that don't work, as wrong passwords are counted. */
  const linkTries = async (req: Request, res: Response, fn: () => Promise<unknown>) => {
    const wait = retryAfter(req, `${clientIp(req)}#link`)
    if (wait) return tooMany(res, wait)
    try {
      await fn()
    } catch (err) {
      if ((err as { status?: number }).status === 410) recordFailure(req, `${clientIp(req)}#link`)
      throw err
    }
  }

  // Whose password a reset link is for, for the page that asks for the new one.
  r.post(
    '/auth/reset/check',
    wrap((req, res) =>
      linkTries(req, res, async () => {
        const link = await openLink('reset', req.body?.code)
        const user = link && (await User.findByPk(link.get('userId') as string))
        if (!user) throw linkGone()
        res.json({ username: user.get('username'), expiresAt: link.get('expiresAt') })
      })
    )
  )

  r.post(
    '/auth/reset',
    wrap((req, res) =>
      linkTries(req, res, async () => {
        const user = await useReset(req.body?.code, req.body?.password)
        clearFailures(user.get('username') as string)
        // They sign in with it next: that way two-step sign-in is asked for as ever.
        res.json({ username: user.get('username') })
      })
    )
  )

  // Invitations: the person picks their own name and password, the admin chose the rest.
  r.post(
    '/auth/invite/check',
    wrap((req, res) =>
      linkTries(req, res, async () => {
        const link = await openInvite(req.body?.code)
        if (!link) throw linkGone()
        res.json({ role: link.get('role'), expiresAt: link.get('expiresAt') })
      })
    )
  )

  r.post(
    '/auth/invite',
    wrap((req, res) =>
      linkTries(req, res, async () => {
        const link = await openInvite(req.body?.code)
        if (!link) throw linkGone()
        const username = String(req.body?.username ?? '').trim()
        if (!username) throw new Error('Give a username')
        if (username.length > 100 || /\p{Cc}/u.test(username)) throw new Error('That username is too long or has characters that can\'t be used')
        checkNewPassword(req.body?.password)
        const passwordHash = await hashPassword(req.body.password)
        if (await User.findOne({ where: { username } })) {
          // Counted, so an invitation can't be used to try out who has an account.
          recordFailure(req, `${clientIp(req)}#link`)
          throw new Error('That username is taken')
        }
        // All or nothing: an account that can't be made leaves the invitation unused.
        const user = await inTurn('take-up-invite', () =>
          User.sequelize!.transaction(async (transaction) => {
            if (!(await claimLink(link, { usedBy: username, transaction }))) throw linkGone()
            const made = await User.create({ username, role: link.get('role'), passwordHash }, { transaction })
            await applyAccess(made, link.get('access') ?? undefined, transaction)
            await made.save({ transaction })
            return made
          })
        )
        await record('Account made from an invitation', { userId: user.get('id') as string, username, summary: [link.get('role'), link.get('note')].filter(Boolean).join(': ') })
        await signedIn(res, user, { method: 'invite', req })
      })
    )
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

  // A second address for this server, for the phone app: see auth/address.ts.
  r.get(
    '/auth/address/key',
    wrap(async (req, res) => {
      const who = await authenticate(req)
      if (!who?.session) return void res.status(401).json({ error: 'Sign in again' })
      const user = who.user.get('id') as string
      res.setHeader('Cache-Control', 'no-store')
      res.json({ user, key: await addressKey(user) })
    })
  )

  r.post(
    '/auth/address/answer',
    wrap(async (req, res) => {
      const { user, question } = (req.body ?? {}) as { user?: unknown; question?: unknown }
      if (typeof user !== 'string' || user.length > 64 || typeof question !== 'string' || !/^[0-9a-f]{32}$/.test(question)) return void res.status(400).json({ error: 'Not a question this server answers' })
      res.json({ answer: await answerAddress(user, question) })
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
