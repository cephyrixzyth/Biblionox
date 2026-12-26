import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { hashPassword, issueToken } from '../src/auth/index.js'
import { resetRateLimits } from '../src/auth/rate-limit.js'
import { AccountLink, ActivityEvent, ApiKey, AuthSession, Library, OAuthGrant, Passkey, Setting, User, UserIdentity, UserLibraryGrant } from '../src/model/index.js'
import { setMailTransport } from '../src/sync/send.js'
import { freshDatabase, userWithToken } from './helpers.js'

const sequelize = await freshDatabase()
const app = createApp(sequelize)
const v2 = '/api/v2'
const saved = { ...process.env }
let admin: Awaited<ReturnType<typeof userWithToken>>
let ada: User
let mails: { to: string; text: string }[] = []

const codeIn = (text: string) => /#\/(?:reset|invite)\/([\w-]+)/.exec(text)![1]
const post = (path: string, body: object, auth: Record<string, string> = {}) => request(app).post(`${v2}${path}`).set(auth).send(body)
/** The answer comes before the mail is sent, so wait a little for it. */
async function forgot(account: string) {
  mails = []
  const res = await post('/auth/forgot', { account })
  for (let i = 0; i < 20 && !mails.length; i++) await new Promise((r) => setTimeout(r, 10))
  return res
}

beforeAll(async () => {
  process.env.PUBLIC_URL = 'https://books.example.com/'
  process.env.SMTP_FROM = 'library@example.com'
  setMailTransport({ sendMail: async (m: { to: string; text: string }) => void mails.push(m) } as never)
  admin = await userWithToken('keeper')
  ada = await User.create({ username: 'ada', passwordHash: await hashPassword('old password'), role: 'user', email: 'ada@example.com' })
})
afterAll(async () => {
  setMailTransport(null)
  process.env = saved
  await sequelize.close()
})
beforeEach(async () => {
  resetRateLimits()
  await AccountLink.destroy({ where: {} })
  await Setting.destroy({ where: { key: 'auth' } })
})

describe('a forgotten password', () => {
  it('is replaced through a mailed link, once, and signs out the other sessions', async () => {
    const token = await issueToken(ada.get('id') as string)
    expect((await forgot('ADA@example.com')).status).toBe(202)
    expect(mails).toHaveLength(1)
    expect(mails[0].to).toBe('ada@example.com')
    expect(mails[0].text).toContain('https://books.example.com/#/reset/')
    const code = codeIn(mails[0].text)
    // Only a hash of the code is kept.
    expect(JSON.stringify(await AccountLink.findAll())).not.toContain(code)

    expect((await post('/auth/reset/check', { code })).body.username).toBe('ada')
    const userId = ada.get('id') as string
    const grant = await OAuthGrant.create({ userId, clientId: 'helper', clientName: 'Helper', refreshHash: 'r', lastUsedAt: new Date() })
    const key = await ApiKey.create({ userId, name: 'Script', keyHash: 'k', prefix: 'p' })
    await Passkey.create({ userId, name: 'Laptop', credentialId: 'c', credentialHash: 'c', publicKey: 'p', site: 'books.example.com' })
    // Too short: the link still works after.
    expect((await post('/auth/reset', { code, password: 'short' })).status).toBe(400)
    const done = await post('/auth/reset', { code, password: 'a new password' })
    expect(done.body).toEqual({ username: 'ada' })
    expect((await request(app).get(`${v2}/me`).set({ Authorization: `Bearer ${token}` })).status).toBe(401)
    expect((await post('/login', { username: 'ada', password: 'old password' })).status).toBe(401)
    // Every other way in ends too.
    expect((await key.reload()).get('revokedAt')).toBeTruthy()
    expect((await grant.reload()).get('revokedAt')).toBeTruthy()
    expect(grant.get('refreshHash')).toBeNull()
    expect(await Passkey.count({ where: { userId } })).toBe(0)
    expect((await post('/login', { username: 'ada', password: 'a new password' })).status).toBe(200)
    expect((await post('/auth/reset', { code, password: 'another password' })).status).toBe(410)
    expect(await ActivityEvent.count({ where: { action: 'Password reset with a link', userId: ada.get('id') } })).toBe(1)
  })

  it('answers the same whether or not there is such an account', async () => {
    const real = await forgot('ada')
    const none = await forgot('nobody')
    expect(mails).toHaveLength(0)
    expect([none.status, none.body]).toEqual([real.status, real.body])
  })

  it('sends nothing for accounts without a password, turned off, or without an address', async () => {
    const sso = await User.create({ username: 'sso', role: 'user', email: 'sso@example.com' })
    await UserIdentity.create({ userId: sso.get('id'), provider: 'oidc', issuer: 'https://id.example.com', subject: 's1' })
    await User.create({ username: 'gone', passwordHash: 'x', role: 'user', email: 'gone@example.com', disabled: true })
    await User.create({ username: 'plain', passwordHash: 'x', role: 'user' })
    for (const name of ['sso', 'gone', 'plain']) {
      expect((await forgot(name)).status).toBe(202)
      expect(mails).toHaveLength(0)
    }
    const link = await post(`/admin/users/${sso.get('id')}/reset-link`, {}, admin.auth)
    expect(link.status).toBe(400)
    expect(link.body.error).toMatch(/single sign-on/)
  })

  it('needs PUBLIC_URL, so a made-up Host header never ends up in a mail', async () => {
    expect((await request(app).get(`${v2}/auth/methods`)).body.reset).toBe(true)
    delete process.env.PUBLIC_URL
    expect((await request(app).get(`${v2}/auth/methods`)).body.reset).toBe(false)
    await forgot('ada')
    expect(mails).toHaveLength(0)
    process.env.PUBLIC_URL = 'https://books.example.com'
  })

  it('limits how many mails an account gets and how often links are tried', async () => {
    let sent = 0
    for (let i = 0; i < 5; i++) {
      await forgot('ada')
      sent += mails.length
    }
    expect(sent).toBe(3)
    for (let i = 0; i < 5; i++) await post('/auth/forgot', { account: 'ada' })
    expect((await post('/auth/forgot', { account: 'ada' })).status).toBe(429)
    resetRateLimits()
    for (let i = 0; i < 10; i++) expect((await post('/auth/reset/check', { code: 'x'.repeat(43) })).status).toBe(410)
    expect((await post('/auth/reset/check', { code: 'x'.repeat(43) })).status).toBe(429)
  })

  it('ends links that are old, or made before the address or password changed', async () => {
    await forgot('ada')
    const code = codeIn(mails[0].text)
    await AccountLink.update({ expiresAt: new Date(Date.now() - 1000) }, { where: {} })
    expect((await post('/auth/reset', { code, password: 'a new password' })).status).toBe(410)
    await forgot('ada')
    const next = codeIn(mails[0].text)
    await request(app).patch(`${v2}/admin/users/${ada.get('id')}`).set(admin.auth).send({ email: 'new@example.com' }).expect(200)
    expect((await post('/auth/reset', { code: next, password: 'a new password' })).status).toBe(410)
  })

  it('can go through an admin, whose step is logged without the link', async () => {
    const reader = await userWithToken('reader', 'user')
    expect((await post(`/admin/users/${ada.get('id')}/reset-link`, {}, reader.auth)).status).toBe(403)
    const res = await post(`/admin/users/${ada.get('id')}/reset-link`, {}, admin.auth)
    expect(res.status).toBe(201)
    const code = codeIn(res.body.url)
    await new Promise((r) => setTimeout(r, 30))
    const log = JSON.stringify(await ActivityEvent.findAll())
    expect(log).toContain('reset-link')
    expect(log).not.toContain(code)
    // Two at the same moment: only one wins.
    const both = await Promise.all([post('/auth/reset', { code, password: 'first password' }), post('/auth/reset', { code, password: 'second password' })])
    expect(both.map((r) => r.status).sort()).toEqual([200, 410])
  })

  it('lets people set their own address after their password', async () => {
    const mine = await userWithToken('mine', 'user')
    await User.update({ passwordHash: await hashPassword('my password') }, { where: { id: mine.id } })
    const put = (body: object) => request(app).put(`${v2}/account/email`).set(mine.auth).send(body)
    expect((await put({ email: 'me@example.com' })).status).toBe(401)
    expect((await put({ email: 'not an address', password: 'my password' })).status).toBe(400)
    expect((await put({ email: ' ME@example.com ', password: 'my password' })).body).toEqual({ email: 'me@example.com' })
    expect((await request(app).get(`${v2}/account`).set(mine.auth)).body).toMatchObject({ email: 'me@example.com', mailedResets: true })
    expect((await put({ email: '', password: 'my password' })).body).toEqual({ email: null })
  })
})

describe('invitations', () => {
  const invite = async (body: object) => {
    const res = await post('/admin/invites', body, admin.auth)
    expect(res.status).toBe(201)
    return { ...res.body, code: codeIn(res.body.url) } as { code: string; url: string; invite: { id: string } }
  }

  it('lets someone pick a name and password, with the role and libraries the admin chose', async () => {
    const open = await Library.create({ name: 'Open', type: 'books', folders: [] })
    await Library.create({ name: 'Closed', type: 'books', folders: [] })
    const made = await invite({ role: 'requester', access: { allLibraries: false, libraryIds: [open.get('id')] }, note: 'Cousin', days: 3 })
    expect((await post('/auth/invite/check', { code: made.code })).body.role).toBe('requester')
    expect((await post('/auth/invite', { code: made.code, username: 'keeper', password: 'long enough' })).body.error).toMatch(/taken/)
    expect((await post('/auth/invite', { code: made.code, username: 'cousin', password: 'short' })).status).toBe(400)
    // What the person sends about their role or access counts for nothing.
    const res = await post('/auth/invite', { code: made.code, username: ' cousin ', password: 'long enough', role: 'admin', access: { allLibraries: true } })
    expect(res.status).toBe(200)
    expect(res.body.user).toMatchObject({ username: 'cousin', role: 'requester' })
    const user = (await User.findOne({ where: { username: 'cousin' } }))!
    expect(user.get('allLibraries')).toBe(false)
    expect((await UserLibraryGrant.findAll({ where: { userId: user.get('id') } })).map((g) => g.get('libraryId'))).toEqual([open.get('id')])
    expect((await AuthSession.findOne({ where: { userId: user.get('id') } }))!.get('method')).toBe('invite')
    expect((await post('/auth/invite', { code: made.code, username: 'second', password: 'long enough' })).status).toBe(410)
    const list = (await request(app).get(`${v2}/admin/invites`).set(admin.auth)).body.invites
    expect(list[0]).toMatchObject({ note: 'Cousin', usedBy: 'cousin', createdBy: 'keeper' })
    expect(JSON.stringify(list)).not.toMatch(/tokenHash/)
    expect(await ActivityEvent.count({ where: { action: 'Account made from an invitation' } })).toBe(1)
  })

  it('makes one account when used twice at once', async () => {
    const { code } = await invite({ role: 'user' })
    const both = await Promise.all(['one', 'two'].map((username) => post('/auth/invite', { code, username, password: 'long enough' })))
    expect(both.map((r) => r.status).sort()).toEqual([200, 410])
    expect(await User.count({ where: { username: ['one', 'two'] } })).toBe(1)
  })

  it('ends when withdrawn, too old, or its admin is no longer one', async () => {
    const a = await invite({ role: 'user' })
    await request(app).delete(`${v2}/admin/invites/${a.invite.id}`).set(admin.auth).expect(204)
    expect((await post('/auth/invite/check', { code: a.code })).status).toBe(410)
    const b = await invite({ role: 'user' })
    await User.update({ role: 'user' }, { where: { id: admin.id } })
    expect((await post('/auth/invite', { code: b.code, username: 'late', password: 'long enough' })).status).toBe(410)
    await User.update({ role: 'admin' }, { where: { id: admin.id } })
    // A reset code is no invitation, nor the other way round.
    expect((await post('/auth/reset', { code: b.code, password: 'long enough' })).status).toBe(410)
  })

  it('checks what the admin asks for, and is for admins only', async () => {
    const reader = await userWithToken('reader2', 'user')
    for (const bad of [{ role: 'owner' }, { days: 0 }, { days: 91 }, { role: 'user', access: { allLibraries: false, libraryIds: [] } }]) expect((await post('/admin/invites', bad, admin.auth)).status).toBe(400)
    expect((await post('/admin/invites', {}, reader.auth)).status).toBe(403)
    expect((await request(app).get(`${v2}/admin/invites`).set(reader.auth)).status).toBe(403)
  })
})
