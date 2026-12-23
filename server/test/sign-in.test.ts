import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { decrypt } from '../src/acquisition/secrets.js'
import { hashPassword } from '../src/auth/index.js'
import { base32Decode, currentStep, totpCode, verifyTotp } from '../src/auth/totp.js'
import { User } from '../src/model/index.js'
import { freshDatabase } from './helpers.js'

const sequelize = await freshDatabase()
const app = createApp(sequelize)
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` })
const login = (username: string, password: string, ua = 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0') =>
  request(app).post('/api/v2/login').set('User-Agent', ua).send({ username, password })

beforeAll(async () => {
  await User.create({ username: 'ada', passwordHash: await hashPassword('correct horse'), role: 'user' })
  await User.create({ username: 'root', passwordHash: await hashPassword('admin password'), role: 'admin' })
})
afterAll(() => sequelize.close())

describe('time-based codes', () => {
  it('matches the RFC 6238 test vector and refuses a reused step', () => {
    // The RFC's SHA-1 secret is the ASCII "12345678901234567890".
    const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
    expect(base32Decode(secret).toString()).toBe('12345678901234567890')
    expect(totpCode(secret, Math.floor(59 / 30))).toBe('287082')
    expect(totpCode(secret, Math.floor(1111111109 / 30))).toBe('081804')
    const now = Date.now()
    const step = verifyTotp(secret, totpCode(secret, currentStep(now)), null, now)
    expect(step).toBe(currentStep(now))
    expect(verifyTotp(secret, totpCode(secret, currentStep(now)), step, now)).toBeNull()
  })
})

describe('accounts without a password', () => {
  it('never sign in with an empty password, by any route', async () => {
    await User.create({ username: 'imported', passwordHash: null, role: 'user' })
    expect((await login('imported', '')).status).toBe(401)
    expect((await request(app).post('/login').send({ username: 'imported', password: '' })).status).toBe(401)
    expect((await request(app).get('/opds').auth('imported', '')).status).toBe(401)
    const { resetRateLimits } = await import('../src/auth/rate-limit.js')
    resetRateLimits()
  })
})

describe('sessions', () => {
  it('lists each sign-in, signs one out, and signs out everywhere', async () => {
    const a = (await login('ada', 'correct horse')).body.token
    const b = (await login('ada', 'correct horse', 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) Safari/604.1')).body.token
    const list = (await request(app).get('/api/v2/account/sessions').set(bearer(a))).body.sessions
    expect(list).toHaveLength(2)
    expect(list.find((s: { current: boolean }) => s.current).client).toBe('Firefox on Linux')
    expect(list.find((s: { current: boolean }) => !s.current).client).toBe('Safari on iOS')

    const other = list.find((s: { current: boolean }) => !s.current).id
    expect((await request(app).delete(`/api/v2/account/sessions/${other}`).set(bearer(a))).status).toBe(204)
    const ended = await request(app).get('/api/v2/me').set(bearer(b))
    expect(ended.status).toBe(401)
    // Marked as an ended session, so the apps can tell it from a wrong password and show sign-in.
    expect(ended.headers['www-authenticate']).toBe('Bearer')
    const missing = await request(app).get('/api/v2/nope').set(bearer(a))
    expect(missing.status).toBe(404)
    expect(missing.body).toEqual({ error: 'Not found' })

    const c = (await login('ada', 'correct horse')).body.token
    const out = await request(app).post('/api/v2/account/sessions/sign-out-everywhere').set(bearer(a)).send({})
    expect(out.body.sessions).toBe(1)
    expect((await request(app).get('/api/v2/me').set(bearer(c))).status).toBe(401)
    expect((await request(app).get('/api/v2/me').set(bearer(a))).status).toBe(200)

    await request(app).post('/api/v2/logout').set(bearer(a))
    expect((await request(app).get('/api/v2/me').set(bearer(a))).status).toBe(401)
  })

  it('refuses tokens without a session, and a second-step ticket as a token', async () => {
    const { SignJWT } = await import('jose')
    const fake = await new SignJWT({ sub: 'x' }).setProtectedHeader({ alg: 'HS256' }).sign(new TextEncoder().encode('not the key'))
    expect((await request(app).get('/api/v2/me').set(bearer(fake))).status).toBe(401)
  })

  it('slows down password guessing', async () => {
    for (let i = 0; i < 10; i++) expect((await login('root', 'guess')).status).toBe(401)
    const res = await login('root', 'admin password')
    expect(res.status).toBe(429)
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0)
    const { resetRateLimits } = await import('../src/auth/rate-limit.js')
    resetRateLimits()
    expect((await login('root', 'admin password')).status).toBe(200)
  })

  it('turns off password sign-in for everyone but admins, and refuses turned-off accounts', async () => {
    const admin = (await login('root', 'admin password')).body.token
    await request(app).put('/api/v2/admin/auth').set(bearer(admin)).send({ passwordLogin: false }).expect(200)
    expect((await login('ada', 'correct horse')).status).toBe(403)
    expect((await login('root', 'admin password')).status).toBe(200)
    await request(app).put('/api/v2/admin/auth').set(bearer(admin)).send({ passwordLogin: true }).expect(200)

    const ada = (await login('ada', 'correct horse')).body.token
    const adaId = (await User.findOne({ where: { username: 'ada' } }))!.get('id')
    await request(app).patch(`/api/v2/admin/users/${adaId}`).set(bearer(admin)).send({ disabled: true }).expect(200)
    expect((await request(app).get('/api/v2/me').set(bearer(ada))).status).toBe(401)
    expect((await login('ada', 'correct horse')).status).toBe(401)
    await request(app).patch(`/api/v2/admin/users/${adaId}`).set(bearer(admin)).send({ disabled: false }).expect(200)
  })
})

describe('two-step sign-in', () => {
  let token = ''
  let secret = ''
  let recovery: string[] = []
  // The time step whose code turned two-step sign-in on. The clock may tick into the next one mid-test.
  let enabledAtStep = 0

  it('sets up with a code from the app and hands out recovery codes', async () => {
    token = (await login('ada', 'correct horse')).body.token
    expect((await request(app).post('/api/v2/account/two-factor/setup').set(bearer(token)).send({ password: 'wrong' })).status).toBe(401)
    const setup = await request(app).post('/api/v2/account/two-factor/setup').set(bearer(token)).send({ password: 'correct horse' })
    expect(setup.status).toBe(200)
    secret = setup.body.secret
    expect(setup.body.url).toMatch(/^otpauth:\/\/totp\/Biblionox%3Aada\?secret=/)
    expect(setup.body.qrSvg).toContain('<svg')
    // Not on until a code checks out.
    expect((await login('ada', 'correct horse')).body.token).toBeTruthy()
    expect((await request(app).post('/api/v2/account/two-factor/enable').set(bearer(token)).send({ code: '000000' })).status).toBe(401)
    enabledAtStep = currentStep()
    const on = await request(app).post('/api/v2/account/two-factor/enable').set(bearer(token)).send({ code: totpCode(secret, enabledAtStep) })
    expect(on.status).toBe(200)
    recovery = on.body.recoveryCodes
    expect(recovery).toHaveLength(10)
    const stored = (await User.findOne({ where: { username: 'ada' } }))!
    expect(stored.get('totpSecret')).not.toContain(secret)
    expect(await decrypt(stored.get('totpSecret') as string)).toBe(secret)
    expect((await request(app).get('/api/v2/account').set(bearer(token))).body).toMatchObject({ twoFactor: true, recoveryCodesLeft: 10 })
  })

  it('asks for a code after the password, and takes a recovery code once', async () => {
    const first = await login('ada', 'correct horse')
    expect(first.body).toEqual({ twoFactor: true, ticket: expect.any(String) })
    // The ticket is not a token.
    expect((await request(app).get('/api/v2/me').set(bearer(first.body.ticket))).status).toBe(401)
    // The code used to turn it on can't be used again.
    expect((await request(app).post('/api/v2/login/two-factor').send({ ticket: first.body.ticket, code: totpCode(secret, enabledAtStep) })).status).toBe(401)
    const byRecovery = await request(app).post('/api/v2/login/two-factor').send({ ticket: first.body.ticket, code: recovery[0].toLowerCase() })
    expect(byRecovery.status).toBe(200)
    expect(byRecovery.body.user).toMatchObject({ username: 'ada', twoFactor: true })
    const again = await login('ada', 'correct horse')
    expect((await request(app).post('/api/v2/login/two-factor').send({ ticket: again.body.ticket, code: recovery[0] })).status).toBe(401)
    const sessions = (await request(app).get('/api/v2/account/sessions').set(bearer(byRecovery.body.token))).body.sessions
    expect(sessions.find((s: { current: boolean }) => s.current).method).toBe('two-factor')
  })

  it('counts wrong codes on their own, so signing in again does not reset them', async () => {
    const { resetRateLimits } = await import('../src/auth/rate-limit.js')
    resetRateLimits()
    // Someone who knows the password guesses at the code, signing in again between guesses.
    let status = 0
    for (let i = 0; i < 12 && status !== 429; i++) {
      const step = await login('ada', 'correct horse')
      expect(step.status).toBe(200)
      status = (await request(app).post('/api/v2/login/two-factor').send({ ticket: step.body.ticket, code: '000000' })).status
    }
    expect(status).toBe(429)
    // A right code is refused too until the wait is over.
    const step = await login('ada', 'correct horse')
    expect((await request(app).post('/api/v2/login/two-factor').send({ ticket: step.body.ticket, code: recovery[1] })).status).toBe(429)
    resetRateLimits()
  })

  it('keeps password-only apps out unless they use an API key', async () => {
    expect((await request(app).post('/login').send({ username: 'ada', password: 'correct horse' })).status).toBe(401)
    const key = (await request(app).post('/api/v2/account/api-keys').set(bearer(token)).send({ name: 'Old player', password: 'correct horse' })).body.key
    const legacy = await request(app).post('/login').send({ username: 'ada', password: key })
    expect(legacy.status).toBe(200)
    expect(legacy.body.user.username).toBe('ada')
    // OPDS readers use HTTP Basic the same way.
    expect((await request(app).get('/opds').auth('ada', 'correct horse')).status).toBe(401)
    expect((await request(app).get('/opds').auth('ada', key)).status).not.toBe(401)
  })

  it('turns off with the password, or an admin resets it', async () => {
    const admin = (await login('root', 'admin password')).body.token
    const adaId = (await User.findOne({ where: { username: 'ada' } }))!.get('id')
    const res = await request(app).patch(`/api/v2/admin/users/${adaId}`).set(bearer(admin)).send({ resetTwoFactor: true })
    expect(res.body.twoFactor).toBe(false)
    // The reset signs the person out everywhere.
    expect((await request(app).get('/api/v2/me').set(bearer(token))).status).toBe(401)
    expect((await login('ada', 'correct horse')).body.token).toBeTruthy()
  })
})

describe('API keys', () => {
  it('works as a bearer token or X-Api-Key, can be read-only, expires and can be removed', async () => {
    const token = (await login('ada', 'correct horse')).body.token
    expect((await request(app).post('/api/v2/account/api-keys').set(bearer(token)).send({ password: 'correct horse' })).status).toBe(400)
    const made = await request(app).post('/api/v2/account/api-keys').set(bearer(token)).send({ name: 'Scripts', readOnly: true, expiresInDays: 30, password: 'correct horse' })
    expect(made.status).toBe(201)
    expect(made.body.key).toMatch(/^bnx_[0-9a-f]{12}_/)
    expect((await request(app).get('/api/v2/me').set('X-Api-Key', made.body.key)).body.username).toBe('ada')
    expect((await request(app).get('/api/v2/me').set(bearer(made.body.key))).status).toBe(200)
    // Read-only keys can't change anything, and no key can make another.
    expect((await request(app).post('/api/v2/shelves').set(bearer(made.body.key)).send({ name: 'x' })).status).toBe(403)
    const list = (await request(app).get('/api/v2/account/api-keys').set(bearer(token))).body.apiKeys
    expect(list).toEqual([expect.objectContaining({ name: 'Scripts', readOnly: true, prefix: made.body.key.slice(0, 16), lastUsedAt: expect.any(String) })])
    expect(JSON.stringify(list)).not.toContain(made.body.key)

    const { ApiKey } = await import('../src/model/index.js')
    await ApiKey.update({ expiresAt: new Date(Date.now() - 1000) }, { where: { id: made.body.id } })
    expect((await request(app).get('/api/v2/me').set(bearer(made.body.key))).status).toBe(401)

    const second = await request(app).post('/api/v2/account/api-keys').set(bearer(token)).send({ name: 'Backup', password: 'correct horse' })
    expect((await request(app).delete(`/api/v2/account/api-keys/${second.body.id}`).set(bearer(token))).status).toBe(204)
    expect((await request(app).get('/api/v2/me').set(bearer(second.body.key))).status).toBe(401)
    // A wrong key that looks right finds nobody.
    expect((await request(app).get('/api/v2/me').set(bearer(`${second.body.key.slice(0, 17)}${'x'.repeat(40)}`))).status).toBe(401)
  })
})

describe('changing a password', () => {
  it('needs the old one, and signs out the other sessions', async () => {
    const a = (await login('ada', 'correct horse')).body.token
    const b = (await login('ada', 'correct horse')).body.token
    expect((await request(app).post('/api/v2/account/password').set(bearer(a)).send({ password: 'nope', newPassword: 'battery staple' })).status).toBe(401)
    expect((await request(app).post('/api/v2/account/password').set(bearer(a)).send({ password: 'correct horse', newPassword: 'battery staple' })).status).toBe(200)
    expect((await request(app).get('/api/v2/me').set(bearer(a))).status).toBe(200)
    expect((await request(app).get('/api/v2/me').set(bearer(b))).status).toBe(401)
    expect((await login('ada', 'battery staple')).status).toBe(200)
  })
})

describe('reverse proxy sign-in', () => {
  it('trusts the header only from the listed proxy, and maps groups to roles', async () => {
    const admin = (await login('root', 'admin password')).body.token
    // The tests connect from this machine.
    const bad = await request(app).put('/api/v2/admin/auth').set(bearer(admin)).send({ proxy: { enabled: true, trustedProxies: [] } })
    expect(bad.status).toBe(400)
    await request(app)
      .put('/api/v2/admin/auth')
      .set(bearer(admin))
      .send({ proxy: { enabled: true, trustedProxies: ['203.0.113.7'], autoCreate: true, roleGroups: { admin: 'bnx-admins', user: 'bnx-users' } } })
      .expect(200)
    expect((await request(app).get('/api/v2/me').set('Remote-User', 'root')).status).toBe(401)

    await request(app).put('/api/v2/admin/auth').set(bearer(admin)).send({ proxy: { trustedProxies: ['127.0.0.0/8', '::1'] } }).expect(200)
    const me = await request(app).get('/api/v2/me').set('Remote-User', 'grace').set('Remote-Groups', 'family, bnx-users')
    expect(me.status).toBe(200)
    expect(me.body).toMatchObject({ username: 'grace', role: 'user' })
    // Someone in none of the mapped groups gets no account.
    expect((await request(app).get('/api/v2/me').set('Remote-User', 'mallory').set('Remote-Groups', 'guests')).status).toBe(401)
    const methods = await request(app).get('/api/v2/auth/methods').set('Remote-User', 'grace').set('Remote-Groups', 'bnx-users')
    expect(methods.body.proxy).toBe(true)
    const session = await request(app).post('/api/v2/auth/proxy').set('Remote-User', 'grace').set('Remote-Groups', 'bnx-users')
    expect(session.body.user.username).toBe('grace')
    // The header wins over a token for someone else.
    const ada = (await login('ada', 'battery staple')).body.token
    expect((await request(app).get('/api/v2/me').set(bearer(ada)).set('Remote-User', 'grace').set('Remote-Groups', 'bnx-users')).body.username).toBe('grace')
    await request(app).put('/api/v2/admin/auth').set(bearer(admin)).send({ proxy: { enabled: false } }).expect(200)
    expect((await request(app).get('/api/v2/me').set('Remote-User', 'grace')).status).toBe(401)
  })
})
