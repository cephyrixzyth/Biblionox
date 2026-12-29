import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { Edition, Holding, ReadingSession, Work } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let me: { id: string; auth: Record<string, string> }
let holdingId = ''
let workId = ''

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize)
  const w = await addWork(sequelize, { title: 'Low Water', editions: [{ format: 'ebook', pageCount: 200, holdings: [{ kind: 'local', files: [{ path: '/books/low.epub' }] }] }] })
  workId = (w as Work).get('id') as string
  holdingId = (await Holding.findOne({ include: [{ model: Edition, as: 'edition', where: { workId } }] }))!.get('id') as string
  me = await userWithToken('reader', 'user')
})
afterAll(() => sequelize.close())

const get = (id = holdingId, auth = me.auth) => request(app).get(`/api/v2/journal/sitting?holdingId=${id}`).set(auth)
const sat = (minutesAgo: number) => ReadingSession.create({ userId: me.id, holdingId, kind: 'read', startedAt: new Date(Date.now() - (minutesAgo + 20) * 60_000), endedAt: new Date(Date.now() - minutesAgo * 60_000), seconds: 1200, fromFraction: 0.1, toFraction: 0.2 })

it('sums up the sitting just ended, with its pages, and nothing of an old one', async () => {
  expect((await get()).body).toEqual({ sitting: null })
  const old = await sat(90)
  expect((await get()).body).toEqual({ sitting: null })
  await old.destroy()
  const s = await sat(1)
  expect((await get()).body.sitting).toEqual({ id: s.get('id'), seconds: 1200, fromFraction: 0.1, toFraction: 0.2, pages: 20, mood: null })
  expect((await get('nonsense')).status).toBe(400)
})

it('keeps how it felt, for its own reader only', async () => {
  const id = (await get()).body.sitting.id
  const put = (mood: unknown, auth = me.auth) => request(app).put(`/api/v2/journal/sessions/${id}/mood`).set(auth).send({ mood })
  expect((await put('gripped')).status).toBe(204)
  expect((await get()).body.sitting.mood).toBe('gripped')
  expect((await request(app).get(`/api/v2/journal/sessions?workId=${workId}`).set(me.auth)).body.sessions[0].mood).toBe('gripped')
  expect((await put('furious')).status).toBe(400)
  const other = await userWithToken('neighbour', 'user')
  expect((await put('calm', other.auth)).status).toBe(404)
  expect((await get(holdingId, other.auth)).body).toEqual({ sitting: null })
  expect((await put(null)).status).toBe(204)
  expect((await get()).body.sitting.mood).toBeNull()
})
