import request from 'supertest'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { hashPassword } from '../src/auth/index.js'
import { AuthSession, KnownDevice, Notification, User } from '../src/model/index.js'
import { freshDatabase } from './helpers.js'

const sequelize = await freshDatabase()
const app = createApp(sequelize)
const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0'
const CHROME = 'Mozilla/5.0 (Windows NT 10.0) Chrome/140.0'
let passwordHash: string

beforeAll(async () => {
  passwordHash = await hashPassword('correct horse')
})
beforeEach(async () => {
  await User.destroy({ where: {} })
  await Notification.destroy({ where: {} })
  await User.create({ username: 'ada', passwordHash, role: 'user' })
  await User.create({ username: 'bob', passwordHash, role: 'user' })
})
afterAll(() => sequelize.close())

async function signIn(username: string, ua: string, cookie?: string, path = '/api/v2/login') {
  const req = request(app).post(path).set('User-Agent', ua)
  if (cookie) req.set('Cookie', cookie)
  const res = await req.send({ username, password: 'correct horse' })
  expect(res.status).toBe(200)
  const set = String(res.headers['set-cookie'])
  // The notification is sent after the answer.
  await new Promise((r) => setTimeout(r, 60))
  return { token: (res.body.token ?? res.body.user.token) as string, set, cookie: set.split(';')[0] }
}
const notices = () => Notification.findAll({ where: { event: 'account.sign-in' }, order: [['createdAt', 'ASC']] })
/** The notices so far, once there are `atLeast` of them: a busy database takes a while to store one. */
async function told(atLeast = 0) {
  for (let i = 0; i < 100 && (await Notification.count({ where: { event: 'account.sign-in' } })) < atLeast; i++) await new Promise((r) => setTimeout(r, 50))
  return notices()
}

it('says nothing about the first sign-in or a browser seen before, and tells about a new one', async () => {
  const first = await signIn('ada', FIREFOX)
  expect(first.set).toMatch(/HttpOnly; SameSite=Lax/)
  await signIn('ada', FIREFOX, first.cookie)
  expect(await told()).toHaveLength(0)
  await signIn('ada', CHROME)
  const [n, ...more] = await told(1)
  expect(more).toHaveLength(0)
  expect(n.get('title')).toContain('Chrome on Windows')
  const ada = (await User.findOne({ where: { username: 'ada' } }))!
  expect(n.get('userId')).toBe(ada.get('id'))

  // The link names the session, and the person can end it.
  const id = /^#\/account\/session\/(.+)$/.exec(n.get('link') as string)![1]
  await request(app).delete(`/api/v2/account/sessions/${id}`).set({ Authorization: `Bearer ${first.token}` }).expect(204)
  expect((await AuthSession.findByPk(id))!.get('revokedAt')).toBeTruthy()
})

it('knows a browser by its mark even when its address and version change, but for each account apart', async () => {
  const { cookie } = await signIn('ada', FIREFOX)
  await signIn('ada', CHROME, cookie)
  expect(await told()).toHaveLength(0)
  await signIn('bob', FIREFOX)
  await signIn('bob', CHROME, cookie)
  expect(await told(1)).toHaveLength(1)
  // A made-up mark is as good as none.
  await signIn('bob', 'Mozilla/5.0 (Macintosh) Safari/600', `biblionox_device=${'a'.repeat(43)}`)
  expect(await told(2)).toHaveLength(2)
  expect(JSON.stringify(await KnownDevice.findAll())).not.toContain(cookie.split('=')[1])
})

it('takes sign-ins from before devices were remembered as known', async () => {
  await signIn('ada', FIREFOX)
  await KnownDevice.destroy({ where: {} })
  await signIn('ada', FIREFOX)
  expect(await told()).toHaveLength(0)
  await KnownDevice.destroy({ where: {} })
  await signIn('ada', CHROME)
  expect(await told(1)).toHaveLength(1)
})

it('covers listening apps, and tells once for one that keeps no cookies', async () => {
  await signIn('ada', FIREFOX)
  await signIn('ada', 'ListeningApp/1.0', undefined, '/login')
  await signIn('ada', 'ListeningApp/1.0', undefined, '/login')
  for (let i = 0; i < 6; i++) await signIn('ada', 'ListeningApp/1.0', undefined, '/login')
  expect(await told(1)).toHaveLength(1)
  expect(await KnownDevice.count()).toBe(6)
})
