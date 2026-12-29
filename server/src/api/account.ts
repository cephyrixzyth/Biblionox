import bcrypt from 'bcryptjs'
import { ownExport } from '../journal/own-export.js'
import { requestAccess } from '../auth/access.js'
import express, { type Request, type Router } from 'express'
import QRCode from 'qrcode'
import { Op } from 'sequelize'
import { decrypt, encrypt } from '../acquisition/secrets.js'
import { checkPassword, hashPassword, hasTwoFactor, newApiKey, requireUser, signOutEverywhere } from '../auth/index.js'
import { linkDirectory } from '../auth/ldap.js'
import { finishAdding, passkeySite, startAdding } from '../auth/passkeys.js'
import { clearFailures, recordFailure, retryAfter } from '../auth/rate-limit.js'
import { cleanEmail, endResetLinks, mailedResets } from '../auth/links.js'
import { checkSecondFactor } from '../auth/second-factor.js'
import { hashRecoveryCode, newRecoveryCodes, newTotpSecret, otpauthUrl, verifyTotp } from '../auth/totp.js'
import { APP_NAME } from '../meta.js'
import { ApiKey, AuthSession, OAuthGrant, Passkey, User, UserIdentity } from '../model/index.js'
import { sessionUserJson } from './auth.js'
import { publicUrl, wrap } from './util.js'
import { UUID } from '../ids.js'


/**
 * Before a change to how someone signs in: their password, or for accounts without one, a
 * two-step code. Accounts with neither (single sign-on only) rely on their session.
 */
async function confirm(req: Request, user: User) {
  const { password, code } = (req.body ?? {}) as { password?: string; code?: string }
  const account = user.get('username') as string
  const wait = retryAfter(req, account)
  if (wait) throw new Error('Too many tries. Wait a few minutes and try again.')
  let ok: boolean
  if (user.get('passwordHash')) ok = await checkPassword(user, password ?? '')
  else if (hasTwoFactor(user)) ok = !!(await checkSecondFactor(user, code ?? ''))
  else ok = true
  if (!ok) {
    recordFailure(req, account)
    throw Object.assign(new Error(user.get('passwordHash') ? 'Your password is wrong' : "That code didn't work"), { status: 401 })
  }
  clearFailures(account)
}

const sessionJson = (s: AuthSession, current?: string) => ({
  id: s.get('id'),
  method: s.get('method'),
  client: s.get('client'),
  ip: s.get('ip'),
  createdAt: s.get('createdAt'),
  lastSeenAt: s.get('lastSeenAt'),
  expiresAt: s.get('expiresAt'),
  current: s.get('id') === current
})

const keyJson = (k: ApiKey) => ({
  id: k.get('id'),
  name: k.get('name'),
  prefix: `bnx_${k.get('prefix')}`,
  readOnly: k.get('readOnly'),
  expiresAt: k.get('expiresAt'),
  lastUsedAt: k.get('lastUsedAt'),
  createdAt: k.get('createdAt')
})

/** Each person's own sign-in settings: password, two-step sign-in, sessions, API keys, kids mode. */
export function accountRouter(): Router {
  const r = express.Router()
  r.use('/account', express.json({ limit: '64kb' }), requireUser)

  // Errors here are about what was sent (400), or a failed check (401).
  const handle = (fn: Parameters<typeof wrap>[0]) =>
    wrap(async (req, res) => {
      try {
        await fn(req, res)
      } catch (err) {
        const status = (err as { status?: number }).status
        if (status && !res.headersSent) return void res.status(status).json({ error: (err as Error).message })
        throw err
      }
    })

  r.get(
    '/account',
    handle(async (req, res) => {
      const user = req.user!
      const identities = await UserIdentity.findAll({ where: { userId: user.get('id') }, order: [['createdAt', 'ASC']] })
      res.json({
        ...(await sessionUserJson(user)),
        hasPassword: !!user.get('passwordHash'),
        email: user.get('email') ?? null,
        mailedResets: mailedResets(),
        recoveryCodesLeft: hasTwoFactor(user) ? ((user.get('recoveryCodes') as string[]) ?? []).length : 0,
        kidsPin: !!user.get('kidsPinHash'),
        identities: identities.map((i) => ({ id: i.get('id'), provider: i.get('provider'), email: i.get('email'), createdAt: i.get('createdAt'), lastLoginAt: i.get('lastLoginAt') }))
      })
    })
  )

  // What this person made here, as one file.
  r.get(
    '/account/export',
    handle(async (req, res) => {
      const own = await ownExport(req.user!, await requestAccess(req))
      res.set('Content-Disposition', `attachment; filename="biblionox-${own.exportedAt.slice(0, 10)}.json"`)
      res.type('application/json').send(JSON.stringify(own, null, 2))
    })
  )

  r.post(
    '/account/password',
    handle(async (req, res) => {
      const user = req.user!
      const { newPassword } = (req.body ?? {}) as { newPassword?: string }
      if (!newPassword || newPassword.length < 8) throw new Error('The new password needs at least 8 characters')
      await confirm(req, user)
      await user.update({ passwordHash: await hashPassword(newPassword) })
      // Everyone else who knew the old password is signed out.
      await signOutEverywhere(user.get('id') as string, req.authSession?.get('id') as string | undefined)
      await endResetLinks(user.get('id') as string)
      res.json({ ok: true })
    })
  )

  // Where to send a link when the password is forgotten. Asks for the password, as whoever can
  // read that mailbox can take the account.
  r.put(
    '/account/email',
    handle(async (req, res) => {
      const user = req.user!
      const email = cleanEmail((req.body ?? {}).email)
      await confirm(req, user)
      await user.update({ email })
      await endResetLinks(user.get('id') as string)
      res.json({ email })
    })
  )

  // Two-step sign-in. Setup makes a secret; it only takes effect once a code from it checks out.
  r.post(
    '/account/two-factor/setup',
    handle(async (req, res) => {
      const user = req.user!
      if (hasTwoFactor(user)) throw new Error('Two-step sign-in is already on')
      await confirm(req, user)
      const secret = newTotpSecret()
      await user.update({ totpSecret: await encrypt(secret), totpEnabledAt: null, totpLastStep: null })
      const url = otpauthUrl(secret, user.get('username') as string, APP_NAME)
      res.json({ secret, url, qrSvg: await QRCode.toString(url, { type: 'svg', margin: 1 }) })
    })
  )

  r.post(
    '/account/two-factor/enable',
    handle(async (req, res) => {
      const user = req.user!
      const stored = user.get('totpSecret') as string | null
      if (hasTwoFactor(user)) throw new Error('Two-step sign-in is already on')
      if (!stored) throw new Error('Start the setup first')
      const step = verifyTotp(await decrypt(stored), String((req.body ?? {}).code ?? ''), null)
      if (step == null) throw Object.assign(new Error("That code didn't work. Check the time on your phone and try the newest code."), { status: 401 })
      const codes = newRecoveryCodes()
      await user.update({ totpEnabledAt: new Date(), totpLastStep: step, recoveryCodes: codes.map(hashRecoveryCode) })
      res.json({ recoveryCodes: codes })
    })
  )

  r.post(
    '/account/two-factor/disable',
    handle(async (req, res) => {
      const user = req.user!
      if (!hasTwoFactor(user)) throw new Error('Two-step sign-in is already off')
      await confirm(req, user)
      await user.update({ totpSecret: null, totpEnabledAt: null, totpLastStep: null, recoveryCodes: [] })
      res.json({ ok: true })
    })
  )

  r.post(
    '/account/two-factor/recovery-codes',
    handle(async (req, res) => {
      const user = req.user!
      if (!hasTwoFactor(user)) throw new Error('Two-step sign-in is off')
      await confirm(req, user)
      const codes = newRecoveryCodes()
      await user.update({ recoveryCodes: codes.map(hashRecoveryCode) })
      res.json({ recoveryCodes: codes })
    })
  )

  // Sessions: everywhere this account is signed in.
  r.get(
    '/account/sessions',
    handle(async (req, res) => {
      const rows = await AuthSession.findAll({
        where: { userId: req.user!.get('id'), revokedAt: null, expiresAt: { [Op.gt]: new Date() } },
        order: [['lastSeenAt', 'DESC']],
        limit: 200
      })
      res.json({ sessions: rows.map((s) => sessionJson(s, req.authSession?.get('id') as string | undefined)) })
    })
  )

  r.delete(
    '/account/sessions/:id',
    handle(async (req, res) => {
      const id = String(req.params.id)
      const [n] = UUID.test(id) ? await AuthSession.update({ revokedAt: new Date() }, { where: { id, userId: req.user!.get('id'), revokedAt: null } }) : [0]
      if (!n) return void res.status(404).json({ error: 'Session not found' })
      res.status(204).end()
    })
  )

  // Signs out every other session, and with everything: true, this one, API keys and older tokens too.
  r.post(
    '/account/sessions/sign-out-everywhere',
    handle(async (req, res) => {
      const user = req.user!
      const everything = (req.body ?? {}).everything === true
      const keep = everything ? undefined : (req.authSession?.get('id') as string | undefined)
      const sessions = await signOutEverywhere(user.get('id') as string, keep)
      let keys = 0
      if (everything) {
        ;[keys] = await ApiKey.update({ revokedAt: new Date() }, { where: { userId: user.get('id'), revokedAt: null } })
        await OAuthGrant.update({ revokedAt: new Date(), refreshHash: null }, { where: { userId: user.get('id'), revokedAt: null } })
        await user.update({ tokensValidAfter: new Date() })
      }
      res.json({ sessions, apiKeys: keys })
    })
  )

  // API keys for scripts and other apps. The key is shown once, when made.
  r.get(
    '/account/api-keys',
    handle(async (req, res) => {
      const rows = await ApiKey.findAll({ where: { userId: req.user!.get('id'), revokedAt: null, grantId: null }, order: [['createdAt', 'DESC']] })
      res.json({ apiKeys: rows.map(keyJson) })
    })
  )

  r.post(
    '/account/api-keys',
    handle(async (req, res) => {
      const user = req.user!
      if (req.apiKey) throw Object.assign(new Error('API keys cannot make other API keys'), { status: 403 })
      const { name, expiresInDays, readOnly } = (req.body ?? {}) as { name?: string; expiresInDays?: number | null; readOnly?: boolean }
      if (!name?.trim()) throw new Error('Give the key a name, so you know later what uses it')
      let expiresAt: Date | null = null
      if (expiresInDays != null) {
        const d = Number(expiresInDays)
        if (!Number.isInteger(d) || d < 1 || d > 3650) throw new Error('A key can last from 1 to 3650 days')
        expiresAt = new Date(Date.now() + d * 86_400_000)
      }
      if ((await ApiKey.count({ where: { userId: user.get('id'), revokedAt: null, grantId: null } })) >= 50) throw new Error('You have 50 keys already; remove one first')
      await confirm(req, user)
      const made = newApiKey()
      const row = await ApiKey.create({ userId: user.get('id'), name: name.trim().slice(0, 120), prefix: made.prefix, keyHash: made.keyHash, readOnly: !!readOnly, expiresAt, createdAt: new Date() })
      res.status(201).json({ ...keyJson(row), key: made.key })
    })
  )

  r.delete(
    '/account/api-keys/:id',
    handle(async (req, res) => {
      const id = String(req.params.id)
      const [n] = UUID.test(id) ? await ApiKey.update({ revokedAt: new Date() }, { where: { id, userId: req.user!.get('id'), revokedAt: null, grantId: null } }) : [0]
      if (!n) return void res.status(404).json({ error: 'Key not found' })
      res.status(204).end()
    })
  )

  // Passkeys. Adding one takes two steps: options for the browser, then what the device answered.
  const passkeyJson = (p: Passkey) => ({ id: p.get('id'), name: p.get('name'), site: p.get('site'), createdAt: p.get('createdAt'), lastUsedAt: p.get('lastUsedAt') ?? null })
  r.get(
    '/account/passkeys',
    handle(async (req, res) => {
      const rows = await Passkey.findAll({ where: { userId: req.user!.get('id') }, order: [['createdAt', 'ASC']] })
      res.json({ possible: !!passkeySite(publicUrl(req)), passkeys: rows.map(passkeyJson) })
    })
  )

  r.post(
    '/account/passkeys/start',
    handle(async (req, res) => {
      if (req.apiKey) throw Object.assign(new Error('API keys cannot add passkeys'), { status: 403 })
      const site = passkeySite(publicUrl(req))
      await confirm(req, req.user!)
      res.json(await startAdding(req.user!, site))
    })
  )

  r.post(
    '/account/passkeys',
    handle(async (req, res) => {
      if (req.apiKey) throw Object.assign(new Error('API keys cannot add passkeys'), { status: 403 })
      const { response, name } = (req.body ?? {}) as { response?: unknown; name?: unknown }
      res.status(201).json(passkeyJson(await finishAdding(req.user!, passkeySite(publicUrl(req)), response, name)))
    })
  )

  r.delete(
    '/account/passkeys/:id',
    handle(async (req, res) => {
      const id = String(req.params.id)
      const n = UUID.test(id) ? await Passkey.destroy({ where: { id, userId: req.user!.get('id') } }) : 0
      if (!n) return void res.status(404).json({ error: 'Passkey not found' })
      res.status(204).end()
    })
  )

  // Links the account someone has in the directory, so they can sign in here with its password.
  r.post(
    '/account/directory',
    handle(async (req, res) => {
      const { username, password } = (req.body ?? {}) as { username?: string; password?: string }
      const name = String(username ?? '')
      const wait = retryAfter(req, name)
      if (wait) throw new Error('Too many tries. Wait a few minutes and try again.')
      if (!(await linkDirectory(req.user!.get('id') as string, name, String(password ?? '')))) {
        recordFailure(req, name)
        throw Object.assign(new Error('Wrong username or password'), { status: 400 })
      }
      clearFailures(name)
      res.status(201).json({ ok: true })
    })
  )

  r.delete(
    '/account/identities/:id',
    handle(async (req, res) => {
      const user = req.user!
      const id = String(req.params.id)
      const row = UUID.test(id) ? await UserIdentity.findOne({ where: { id, userId: user.get('id') } }) : null
      if (!row) return void res.status(404).json({ error: 'Not linked' })
      // Keep at least one way in.
      if (!user.get('passwordHash') && (await UserIdentity.count({ where: { userId: user.get('id') } })) === 1) {
        throw new Error('Set a password first, or you would have no way to sign in')
      }
      await row.destroy()
      res.status(204).end()
    })
  )

  // Kids mode: only books rated for children, and nothing can be changed. A PIN locks it on.
  r.post(
    '/account/kids-mode',
    handle(async (req, res) => {
      const user = req.user!
      const { on, pin } = (req.body ?? {}) as { on?: boolean; pin?: string }
      if (on === true) {
        if (pin !== undefined && pin !== '' && !/^\d{4,8}$/.test(pin)) throw new Error('The PIN must be 4 to 8 digits')
        await user.update({ kidsMode: true, kidsPinHash: pin ? await hashPassword(pin) : user.get('kidsPinHash') })
      } else if (on === false) {
        const hash = user.get('kidsPinHash') as string | null
        if (hash) {
          const account = `${user.get('username')}#kids`
          const wait = retryAfter(req, account)
          if (wait) throw Object.assign(new Error('Too many tries. Wait a few minutes.'), { status: 429 })
          if (!(await bcrypt.compare(String(pin ?? ''), hash))) {
            recordFailure(req, account)
            throw Object.assign(new Error('Wrong PIN'), { status: 401 })
          }
          clearFailures(account)
        }
        await user.update({ kidsMode: false })
      } else throw new Error('Say whether kids mode should be on or off')
      res.json(await sessionUserJson(user))
    })
  )

  return r
}
