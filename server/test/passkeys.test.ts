import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.js'
import { saveAuthConfig } from '../src/auth/config.js'
import { hashPassword } from '../src/auth/index.js'
import { passkeySite } from '../src/auth/passkeys.js'
import { AuthSession, Notification, Passkey, User } from '../src/model/index.js'
import { freshDatabase } from './helpers.js'

const SITE = 'https://books.example.com'
const sequelize = await freshDatabase()
const app = createApp(sequelize)
const before = process.env.PUBLIC_URL
let ada: User
let token = ''

/* A device that holds passkeys, in as little code as the format allows. */

const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64url')
const head = (major: number, n: number) => (n < 24 ? Buffer.from([(major << 5) | n]) : n < 256 ? Buffer.from([(major << 5) | 24, n]) : Buffer.from([(major << 5) | 25, n >> 8, n & 255]))
function cbor(v: number | string | Uint8Array | Map<unknown, unknown>): Buffer {
  if (typeof v === 'number') return v < 0 ? head(1, -1 - v) : head(0, v)
  if (typeof v === 'string') return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)])
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k as string), cbor(x as string)])])
  return Buffer.concat([head(2, v.length), v])
}

class Device {
  readonly id = randomBytes(32)
  private readonly key: KeyObject
  private readonly cose: Buffer
  counter = 0
  constructor() {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const jwk = publicKey.export({ format: 'jwk' })
    this.key = privateKey
    this.cose = cbor(new Map<number, number | Buffer>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, 'base64url')], [-3, Buffer.from(jwk.y!, 'base64url')]]))
  }
  private authData(site: string, flags: number, rest = Buffer.alloc(0)) {
    const counter = Buffer.alloc(4)
    counter.writeUInt32BE(++this.counter)
    return Buffer.concat([createHash('sha256').update(new URL(site).hostname).digest(), Buffer.from([flags]), counter, rest])
  }
  private client(type: string, challenge: string, origin: string) {
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }))
  }
  register(challenge: string, origin = SITE, checked = true) {
    const length = Buffer.from([0, this.id.length])
    const authData = this.authData(origin, 0x41 | (checked ? 4 : 0), Buffer.concat([Buffer.alloc(16), length, this.id, this.cose]))
    const attestationObject = cbor(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]))
    return { id: b64(this.id), rawId: b64(this.id), type: 'public-key', clientExtensionResults: {}, response: { clientDataJSON: b64(this.client('webauthn.create', challenge, origin)), attestationObject: b64(attestationObject), transports: ['internal'] } }
  }
  answer(challenge: string, origin = SITE, checked = true) {
    const authData = this.authData(origin, 1 | (checked ? 4 : 0))
    const clientData = this.client('webauthn.get', challenge, origin)
    const signature = sign('sha256', Buffer.concat([authData, createHash('sha256').update(clientData).digest()]), this.key)
    return { id: b64(this.id), rawId: b64(this.id), type: 'public-key', clientExtensionResults: {}, response: { clientDataJSON: b64(clientData), authenticatorData: b64(authData), signature: b64(signature) } }
  }
}

const post = (path: string, body: object = {}, as = token) => request(app).post(`/api/v2${path}`).set(as ? { Authorization: `Bearer ${as}` } : {}).send(body)
const begin = async () => (await post('/account/passkeys/start', { password: 'correct horse' }).expect(200)).body
const challenge = async () => (await post('/auth/passkey/start', {}, '').expect(200)).body.challenge as string
const finish = (response: object) => post('/auth/passkey/finish', { response }, '')
async function added(name = 'Laptop') {
  const device = new Device()
  const made = await post('/account/passkeys', { response: device.register((await begin()).challenge), name }).expect(201)
  return { device, id: made.body.id as string }
}

beforeAll(async () => {
  process.env.PUBLIC_URL = SITE
  ada = await User.create({ username: 'ada', passwordHash: await hashPassword('correct horse'), role: 'user' })
  token = (await post('/login', { username: 'ada', password: 'correct horse' }, '').expect(200)).body.token
})
beforeEach(async () => {
  await Passkey.destroy({ where: {} })
})
afterAll(async () => {
  if (before === undefined) delete process.env.PUBLIC_URL
  else process.env.PUBLIC_URL = before
  await sequelize.close()
})

describe('where passkeys can be used', () => {
  it('is at a name over https, or on this computer', () => {
    expect(passkeySite('https://books.example.com:8443/x')).toEqual({ id: 'books.example.com', origin: 'https://books.example.com:8443' })
    expect(passkeySite('http://localhost:3333')).toEqual({ id: 'localhost', origin: 'http://localhost:3333' })
    for (const no of ['http://books.example.com', 'https://203.0.113.5', 'https://[::1]:3333', 'http://127.0.0.1:3333']) expect(passkeySite(no)).toBeNull()
  })

  it('says so elsewhere instead of failing in the browser', async () => {
    process.env.PUBLIC_URL = 'https://203.0.113.5'
    try {
      expect((await request(app).get('/api/v2/account/passkeys').set('Authorization', `Bearer ${token}`)).body.possible).toBe(false)
      expect((await post('/account/passkeys/start', { password: 'correct horse' }).expect(400)).body.error).toContain('https')
      expect((await request(app).get('/api/v2/auth/methods')).body.passkey).toBe(false)
    } finally {
      process.env.PUBLIC_URL = SITE
    }
  })
})

describe('adding a passkey', () => {
  it('needs the password, and each challenge works once', async () => {
    await post('/account/passkeys/start', { password: 'wrong' }).expect(401)
    const options = await begin()
    expect(options).toMatchObject({ rp: { id: 'books.example.com' }, user: { name: 'ada' }, authenticatorSelection: { residentKey: 'required', userVerification: 'required' } })
    expect((await request(app).get('/api/v2/auth/methods')).body.passkey).toBe(false)
    const device = new Device()
    const made = await post('/account/passkeys', { response: device.register(options.challenge), name: '  My laptop ' }).expect(201)
    expect(made.body).toMatchObject({ name: 'My laptop', site: 'books.example.com', lastUsedAt: null })
    expect(JSON.stringify(made.body)).not.toContain(b64(device.id))
    await post('/account/passkeys', { response: new Device().register(options.challenge) }).expect(400)
    expect((await request(app).get('/api/v2/auth/methods')).body.passkey).toBe(true)
    // The same device is told not to make another.
    expect((await begin()).excludeCredentials.map((c: { id: string }) => c.id)).toEqual([b64(device.id)])
  })

  it("refuses another site, a device that didn't check who it was, and a challenge made for someone else", async () => {
    await post('/account/passkeys', { response: new Device().register((await begin()).challenge, 'https://books.example.net') }).expect(400)
    await post('/account/passkeys', { response: new Device().register((await begin()).challenge, SITE, false) }).expect(400)
    await post('/account/passkeys', { response: new Device().register(await challenge()) }).expect(400)
    await User.create({ username: 'ben', passwordHash: await hashPassword('battery staple'), role: 'user' })
    const ben = (await post('/login', { username: 'ben', password: 'battery staple' }, '')).body.token
    await post('/account/passkeys', { response: new Device().register((await begin()).challenge) }, ben).expect(400)
    await post('/account/passkeys', { response: { id: 'x' } }).expect(400)
    expect(await Passkey.count()).toBe(0)
  })

  it('can be undone, by its owner only', async () => {
    const { device, id } = await added()
    const ben = (await post('/login', { username: 'ben', password: 'battery staple' }, '')).body.token
    await request(app).delete(`/api/v2/account/passkeys/${id}`).set('Authorization', `Bearer ${ben}`).expect(404)
    await request(app).delete(`/api/v2/account/passkeys/${id}`).set('Authorization', `Bearer ${token}`).expect(204)
    await finish(device.answer(await challenge())).expect(401)
  })
})

describe('signing in with a passkey', () => {
  it('starts a session with no password, also past two-step sign-in', async () => {
    const { device } = await added()
    await ada.update({ totpEnabledAt: new Date(), totpSecret: 'x' })
    const res = await finish(device.answer(await challenge())).expect(200)
    expect(res.body.user.username).toBe('ada')
    await request(app).get('/api/v2/me').set('Authorization', `Bearer ${res.body.token}`).expect(200)
    expect(await AuthSession.count({ where: { method: 'passkey' } })).toBe(1)
    expect((await Passkey.findOne())!.get('lastUsedAt')).toBeTruthy()
    await ada.update({ totpEnabledAt: null, totpSecret: null })
  })

  it('tells people about a passkey sign-in from somewhere new', async () => {
    const { device } = await added()
    await Notification.destroy({ where: {} })
    const response = device.answer(await challenge())
    await request(app).post('/api/v2/auth/passkey/finish').set('User-Agent', 'Mozilla/5.0 (Windows NT 10.0) Chrome/140.0').send({ response }).expect(200)
    // It is sent after the answer.
    await vi.waitFor(async () => expect(await Notification.count({ where: { event: 'account.sign-in', userId: ada.get('id') } })).toBe(1), { timeout: 5000 })
  })

  it('refuses a replay, a copied key, another site, an unchecked person and a stranger', async () => {
    const { device } = await added()
    const answer = device.answer(await challenge())
    await finish(answer).expect(200)
    await finish(answer).expect(401)
    // A count that goes backwards means two devices hold the same key.
    device.counter = 0
    await finish(device.answer(await challenge())).expect(401)
    device.counter = 50
    await finish(device.answer(await challenge(), 'https://books.example.net')).expect(401)
    await finish(device.answer(await challenge(), SITE, false)).expect(401)
    await finish(device.answer(b64(randomBytes(32)))).expect(401)
    await finish(device.answer((await begin()).challenge)).expect(401)
    await finish(new Device().answer(await challenge())).expect(401)
    // Someone else's key under this one's id.
    const thief = new Device()
    await finish({ ...thief.answer(await challenge()), id: b64(device.id), rawId: b64(device.id) }).expect(401)
    for (const junk of [{}, { id: b64(device.id) }, { id: 5 }]) await finish(junk).expect(401)
    await finish(device.answer(await challenge())).expect(200)
  })

  it('follows the rules for the account', async () => {
    const { device } = await added()
    await ada.update({ disabled: true })
    await finish(device.answer(await challenge())).expect(401)
    await ada.update({ disabled: false })
    await saveAuthConfig({ passwordLogin: false })
    await finish(device.answer(await challenge())).expect(403)
    await saveAuthConfig({ passwordLogin: true })
    await User.destroy({ where: { username: 'ben' } })
    await finish(device.answer(await challenge())).expect(200)
  })

  it('ends when an admin resets the account, but not when its owner changes their own password', async () => {
    const boss = await User.create({ username: 'boss', passwordHash: await hashPassword('keys to the place'), role: 'admin' })
    const admin = (await post('/login', { username: 'boss', password: 'keys to the place' }, '').expect(200)).body.token as string
    const reset = (body: object) => request(app).patch(`/api/v2/admin/users/${ada.get('id')}`).set('Authorization', `Bearer ${admin}`).send(body).expect(200)
    // Those signed out by the last reset sign in again to add the next one.
    const back = async (password: string) => {
      await new Promise((r) => setTimeout(r, 1100))
      token = (await post('/login', { username: 'ada', password }, '').expect(200)).body.token
    }

    const kept = await added()
    await post('/account/password', { password: 'correct horse', newPassword: 'correct horse' }).expect(200)
    await reset({ role: 'user' })
    await finish(kept.device.answer(await challenge())).expect(200)

    for (const body of [{ password: 'correct horse' }, { resetTwoFactor: true }, { disabled: true }]) {
      await Passkey.destroy({ where: {} })
      const { device } = await added()
      await reset(body)
      await reset({ disabled: false })
      await finish(device.answer(await challenge())).expect(401)
      expect(await Passkey.count()).toBe(0)
      await back('correct horse')
    }
    await boss.destroy()
  })
})
