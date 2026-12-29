import request from 'supertest'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { remindLibraryBooks } from '../src/library/library-books.js'
import { Notification } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

const sequelize = await freshDatabase()
const app = createApp(sequelize)
afterAll(() => sequelize.close())
type Person = Awaited<ReturnType<typeof userWithToken>>
let ada: Person, ben: Person
beforeAll(async () => {
  ada = await userWithToken('ada')
  ben = await userWithToken('ben', 'user')
})
const list = async (who: Person) => (await request(app).get('/api/v2/borrowed').set(who.auth)).body
const add = (who: Person, body: object) => request(app).post('/api/v2/borrowed').set(who.auth).send(body)
const change = (who: Person, id: string, body: object) => request(app).patch(`/api/v2/borrowed/${id}`).set(who.auth).send(body)

it('keeps each person their own borrowed books, the soonest due first', async () => {
  expect((await request(app).get('/api/v2/borrowed')).status).toBe(401)
  expect((await add(ben, { author: 'Nobody' })).status).toBe(400)
  expect((await add(ben, { title: 'Fog', dueOn: '2026-02-30' })).status).toBe(400)
  await add(ben, { title: 'Undated' })
  await add(ben, { title: 'Later', dueOn: '2026-05-20' })
  await add(ben, { title: ' The  Bell ', author: 'Mira Vale', place: 'Town Library', dueOn: '2026-05-04' })
  expect((await list(ben)).out).toMatchObject([{ title: 'The Bell', author: 'Mira Vale', place: 'Town Library', renewals: 0 }, { title: 'Later' }, { title: 'Undated', dueOn: null }])
  expect(await list(ada)).toEqual({ out: [], returned: [] })
})

it('renews, returns and removes one, and only for whoever has it', async () => {
  const { id } = (await add(ben, { title: 'Kelp', dueOn: '2026-07-01' })).body
  expect((await change(ada, id, { returned: true })).status).toBe(404)
  expect((await change(ben, id, { renewed: true })).status).toBe(400)
  expect((await change(ben, id, { renewed: true, dueOn: '2026-07-22' })).body).toMatchObject({ dueOn: '2026-07-22', renewals: 1 })
  await change(ben, id, { returned: true })
  expect((await list(ben)).returned).toMatchObject([{ title: 'Kelp' }])
  expect((await request(app).delete(`/api/v2/borrowed/${id}`).set(ada.auth)).status).toBe(404)
  expect((await request(app).delete(`/api/v2/borrowed/${id}`).set(ben.auth)).status).toBe(204)
  expect((await list(ben)).returned).toEqual([])
})

it('reminds once before a book is due, once when it is late, and again after a renewal', async () => {
  const at = (day: string) => remindLibraryBooks(new Date(`${day}T09:00:00Z`))
  const told = async () => (await Notification.findAll({ where: { event: 'library.due' }, order: [['createdAt', 'ASC']] })).map((n) => [n.get('userId'), n.get('body')])
  expect(await at('2026-04-30')).toBe(0)
  expect(await at('2026-05-01')).toBe(1)
  expect(await at('2026-05-04')).toBe(0)
  expect(await at('2026-05-05')).toBe(1)
  expect(await at('2026-05-06')).toBe(0)
  expect(await told()).toEqual([
    [ben.id, 'The Bell is due back at Town Library on 2026-05-04.'],
    [ben.id, 'The Bell was due back at Town Library on 2026-05-04.']
  ])
  const bell = (await list(ben)).out[0]
  await change(ben, bell.id, { renewed: true, dueOn: '2026-05-08' })
  expect(await at('2026-05-06')).toBe(1)
  await change(ben, bell.id, { returned: true })
  expect(await at('2026-05-12')).toBe(0)
})
