import request from 'supertest'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { mergeWorks } from '../src/housekeeping/duplicates.js'
import { addWork } from '../src/library/catalog.js'
import { Work } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

const sequelize = await freshDatabase()
const app = createApp(sequelize)
afterAll(() => sequelize.close())
type Person = Awaited<ReturnType<typeof userWithToken>>
let admin: Person, ben: Person
let id = ''
const book = async (title: string) => ((await addWork(sequelize, { title, editions: [{ format: 'ebook', holdings: [{ kind: 'local', files: [] }] }] })) as Work).get('id') as string
const parts = async (who: Person, work = id) => (await request(app).get(`/api/v2/works/${work}/parts`).set(who.auth)).body.parts
const save = (who: Person, list: unknown, work = id) => request(app).put(`/api/v2/works/${work}/parts`).set(who.auth).send({ parts: list })

beforeAll(async () => {
  admin = await userWithToken('ada')
  ben = await userWithToken('ben', 'user')
  id = await book('Harbour Tales')
})

it('lists the stories in a book, written only by an admin', async () => {
  expect((await save(ben, [{ title: 'Fog' }])).status).toBe(403)
  expect((await save(admin, 'Fog')).status).toBe(400)
  expect((await save(admin, Array(501).fill({ title: 'x' }))).status).toBe(400)
  const r = await save(admin, [{ title: ' Fog  Signal ', authors: 'Mira Vale' }, { title: '' }, { title: 'The Bell' }])
  expect(r.body.parts).toMatchObject([{ title: 'Fog Signal', authors: 'Mira Vale', readAt: null }, { title: 'The Bell', authors: null }])
  expect((await request(app).get(`/api/v2/works/${id}/parts/found`).set(admin.auth)).body).toEqual({ titles: [] })
})

it('ticks a story off for one person, and keeps the tick when the list is put in another order', async () => {
  const [fog] = await parts(ben)
  const mark = (read: unknown) => request(app).put(`/api/v2/parts/${fog.id}/read`).set(ben.auth).send({ read })
  expect((await mark('yes')).status).toBe(400)
  await mark(true)
  expect((await mark(true)).body.parts[0].readAt).toBeTruthy()
  expect((await parts(admin))[0].readAt).toBeNull()
  await save(admin, [{ title: 'The Bell' }, { title: 'fog signal' }])
  expect((await parts(ben)).map((p: { title: string; readAt: string | null }) => [p.title, !!p.readAt])).toEqual([['The Bell', false], ['fog signal', true]])
  expect((await request(app).put('/api/v2/parts/nothing/read').set(ben.auth).send({ read: true })).status).toBe(404)
})

it('finds a book by a story in it or who wrote the story', async () => {
  await save(admin, [{ title: 'Fog Signal', authors: 'Mira Vale' }])
  for (const words of ['fog signal', 'mira']) {
    const r = await request(app).get('/api/v2/search').query({ q: words }).set(ben.auth)
    expect(r.body.works.map((w: { id: string }) => w.id)).toEqual([id])
  }
})

it('brings the stories along when books are merged, each once', async () => {
  const other = await book('Harbour Tales (copy)')
  await save(admin, [{ title: 'Fog Signal' }, { title: 'Low Tide' }], other)
  await mergeWorks(sequelize, id, [other])
  expect((await parts(ben)).map((p: { title: string }) => p.title).sort()).toEqual(['Fog Signal', 'Low Tide'])
})
