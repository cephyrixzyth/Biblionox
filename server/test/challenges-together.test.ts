import request from 'supertest'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { User } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

const sequelize = await freshDatabase()
const app = createApp(sequelize)
afterAll(() => sequelize.close())
type Person = Awaited<ReturnType<typeof userWithToken>>
let ada: Person, ben: Person, cat: Person
let id = ''
const share = (who: Person, on: boolean) => request(app).patch('/api/v2/social').set(who.auth).send({ share: on })
const cards = async (who: Person) => (await request(app).get('/api/v2/challenges').set(who.auth)).body.challenges
const offered = async (who: Person) => (await request(app).get('/api/v2/challenges/open').set(who.auth)).body.challenges
const open = (who: Person, card: string, body: object = { open: true }) => request(app).patch(`/api/v2/challenges/${card}`).set(who.auth).send(body)
const join = (who: Person, card: string) => request(app).post(`/api/v2/challenges/open/${card}`).set(who.auth)

beforeAll(async () => {
  ada = await userWithToken('ada', 'user')
  ben = await userWithToken('ben', 'user')
  cat = await userWithToken('cat', 'user')
  id = (await request(app).post('/api/v2/challenges').set(ada.auth).send({ name: 'Winter card', prompts: ['Set at sea', 'A blue cover'] })).body.id
})

it('opens a card only for someone who shares their reading, and only their own', async () => {
  expect((await open(ada, id)).status).toBe(400)
  await share(ada, true)
  expect((await open(ada, id, { open: 'yes' })).status).toBe(400)
  expect((await open(ben, id)).status).toBe(404)
  expect((await open(ada, id)).body).toMatchObject({ open: true, others: [] })
  expect(await offered(ada)).toEqual([])
  expect(await offered(ben)).toEqual([{ id, name: 'Winter card', by: 'ada', prompts: ['Set at sea', 'A blue cover'] }])
})

it('gives those who join a card of their own, and shows everyone how far the others are', async () => {
  expect((await join(ben, id)).status).toBe(400)
  await share(ben, true)
  const mine = (await join(ben, id)).body
  expect(mine.prompts.map((p: { done: boolean }) => p.done)).toEqual([false, false])
  expect(mine.others).toEqual([{ username: 'ada', done: 0, total: 2 }])
  expect((await join(ben, id)).status).toBe(404)
  await request(app).put(`/api/v2/challenges/${mine.id}/prompts/${mine.prompts[0].id}`).set(ben.auth).send({ done: true })
  expect((await cards(ada))[0].others).toEqual([{ username: 'ben', done: 1, total: 2 }])
  expect((await cards(ada))[0].prompts[0].done).toBe(false)
})

it('offers one challenge once, though two people have it open', async () => {
  await open(ben, (await cards(ben))[0].id)
  expect(await offered(cat)).toHaveLength(1)
})

it('shows nothing of someone who stops sharing, or in kids mode', async () => {
  await share(ben, false)
  expect((await cards(ada))[0].others).toEqual([])
  await User.update({ kidsMode: true }, { where: { id: cat.id } })
  expect(await offered(cat)).toEqual([])
  expect((await join(cat, id)).status).toBe(403)
  await User.update({ kidsMode: false }, { where: { id: cat.id } })
})

it('stops offering a card, and leaves the others theirs when the first is removed', async () => {
  await open(ada, id, { open: false })
  expect(await offered(cat)).toEqual([])
  await request(app).delete(`/api/v2/challenges/${id}`).set(ada.auth)
  expect(await cards(ben)).toHaveLength(1)
})
