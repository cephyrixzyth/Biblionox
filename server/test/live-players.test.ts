import { randomUUID } from 'node:crypto'
import request from 'supertest'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { findRoom, playersOf, waitForCommands, waitInRoom } from '../src/library/live-players.js'
import { Edition, Holding, Library, UserLibraryGrant, type Work } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

const sequelize = await freshDatabase()
const app = createApp(sequelize)
afterAll(() => sequelize.close())
type Person = Awaited<ReturnType<typeof userWithToken>>
let ada: Person, ben: Person, cleo: Person
let holdingId = ''
const post = (who: Person, path: string, body: object) => request(app).post(`/api/v2/listening${path}`).set(who.auth).send(body)
const playing = { title: 'Low Water', playing: true, position: 60, duration: 600, rate: 1 }

beforeAll(async () => {
  ada = await userWithToken('ada')
  ben = await userWithToken('ben', 'user')
  cleo = await userWithToken('cleo', 'user')
  const libraryId = (await Library.create({ name: 'Books', type: 'books', folders: [] })).get('id') as string
  const other = (await Library.create({ name: 'Other', type: 'books', folders: [] })).get('id') as string
  const work = (await addWork(sequelize, { title: 'Low Water', editions: [{ format: 'audiobook', holdings: [{ kind: 'local', libraryId, files: [] }] }] })) as Work
  holdingId = (await Holding.findOne({ include: [{ model: Edition, as: 'edition', where: { workId: work.get('id') } }] }))!.get('id') as string
  await cleo.user.update({ allLibraries: false })
  await UserLibraryGrant.create({ userId: cleo.id, libraryId: other })
})

it('passes what one player is told to another of the same person, and to nobody else', async () => {
  const id = randomUUID()
  const waiting = post(ada, `/players/${id}/wait`, { name: 'Kitchen', state: playing }).then((r) => r.body)
  let seen: { id: string; name: string; position: number }[] = []
  await expect.poll(async () => (seen = (await request(app).get('/api/v2/listening/players').set(ada.auth)).body.players).length).toBe(1)
  expect(seen[0]).toMatchObject({ id, name: 'Kitchen', title: 'Low Water', playing: true, position: 60 })
  expect((await request(app).get('/api/v2/listening/players').set(ben.auth)).body.players).toEqual([])
  expect((await post(ben, `/players/${id}/do`, { do: 'pause' })).status).toBe(404)
  expect((await post(ada, `/players/${id}/do`, { do: 'explode' })).status).toBe(400)
  expect((await post(ada, `/players/${id}/do`, { do: 'seek' })).status).toBe(400)
  expect((await post(ada, `/players/${id}/do`, { do: 'pause' })).status).toBe(204)
  expect(await waiting).toEqual({ commands: [{ do: 'pause' }] })
  // Told while it was between questions: kept for the next one.
  await post(ada, `/players/${id}/do`, { do: 'seek', value: 90 })
  expect((await post(ada, `/players/${id}/wait`, { name: 'Kitchen', state: playing })).body).toEqual({ commands: [{ do: 'seek', value: 90 }] })
  await request(app).delete(`/api/v2/listening/players/${id}`).set(ada.auth)
  expect((await post(ada, `/players/${id}/do`, { do: 'pause' })).status).toBe(404)
})

it('answers with nothing when nothing happens, and lets an older question go', async () => {
  const id = randomUUID()
  const first = waitForCommands(ada.id, id, { name: 'A' }, () => undefined, 60_000)
  const second = waitForCommands(ada.id, id, { name: 'A' }, () => undefined, 30)
  expect(await first).toEqual([])
  expect(await second).toEqual([])
})

it('keeps a room in step, for people who can play the book', async () => {
  const opened = await post(ada, '/rooms', { holdingId, state: playing })
  expect(opened.status).toBe(201)
  const { code } = opened.body
  const [a, b] = [randomUUID(), randomUUID()]
  const mine = (await post(ada, `/rooms/${code}/wait`, { place: a, since: 0 })).body
  expect(mine).toMatchObject({ position: 60, playing: true, people: ['ada'] })
  const waiting = post(ada, `/rooms/${code}/wait`, { place: a, since: mine.version }).then((r) => r.body)
  await expect.poll(async () => (await post(ben, `/rooms/${code}/wait`, { place: b, since: 0 })).body.people).toEqual(['ada', 'ben'])
  const joined = await waiting
  expect(joined.people).toEqual(['ada', 'ben'])
  const next = post(ada, `/rooms/${code}/wait`, { place: a, since: joined.version }).then((r) => r.body)
  await request(app).put(`/api/v2/listening/rooms/${code}`).set(ben.auth).send({ state: { ...playing, playing: false, position: 75 } })
  expect(await next).toMatchObject({ playing: false, position: 75, by: 'ben' })
  // No room for a book someone may not have, nor for a child.
  expect((await post(cleo, `/rooms/${code}/wait`, { place: randomUUID(), since: 0 })).status).toBe(404)
  expect((await post(cleo, '/rooms', { holdingId })).status).toBe(404)
  await ben.user.update({ kidsMode: true })
  expect((await post(ben, `/rooms/${code}/wait`, { place: b, since: 0 })).status).toBe(403)
  await request(app).delete(`/api/v2/listening/rooms/${code}/${a}`).set(ada.auth)
  expect((await waitInRoom(findRoom(code), b, 'ben', 0, () => undefined)).people).toEqual(['ben'])
  expect((await post(ada, '/rooms/nothing/wait', { place: a })).status).toBe(404)
})

it('drops a player whose page was closed, unless it asks again', async () => {
  const id = randomUUID()
  let cut = () => undefined as void
  const waiting = waitForCommands(ben.id, id, { name: 'Kitchen' }, (stop) => (cut = stop), 60_000)
  cut()
  expect(await waiting).toEqual([])
  expect(playersOf(ben.id)).toHaveLength(1)
  await expect.poll(() => playersOf(ben.id).length, { timeout: 4000 }).toBe(0)
  const again = waitForCommands(ben.id, id, { name: 'Kitchen' }, (stop) => (cut = stop), 60_000)
  cut()
  await waitForCommands(ben.id, id, { name: 'Kitchen' }, () => undefined, 2700)
  expect(await again).toEqual([])
  expect(playersOf(ben.id)).toHaveLength(1)
}, 10_000)
