import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { goalsWithProgress, periodStart } from '../src/journal/stats.js'
import { addWork } from '../src/library/catalog.js'
import { latestEvents } from '../src/library/progress.js'
import { Edition, Holding, Library, Read, ReadingSession, Work } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let auth: Record<string, string>
let otherAuth: Record<string, string>
let userId = ''
let workId = ''
let holdingId = ''
const NOW = new Date('2026-06-17T12:00:00Z') // a Wednesday

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize)
  const lib = await Library.create({ name: 'Books', type: 'books', folders: ['/books'] })
  const w = await addWork(sequelize, { title: 'Low Water', editions: [{ format: 'ebook', pageCount: 200, holdings: [{ kind: 'local', libraryId: lib.get('id') as string, files: [{ path: '/books/low.epub' }] }] }] })
  workId = (w as Work).get('id') as string
  holdingId = (await Holding.findOne({ include: [{ model: Edition, as: 'edition', where: { workId } }] }))!.get('id') as string
  const u = await userWithToken('reader', 'user')
  userId = u.id
  auth = u.auth
  otherAuth = (await userWithToken('neighbour', 'user')).auth
})
afterAll(() => sequelize.close())

const log = (body: object, as = auth) => request(app).post(`/api/v2/journal/works/${workId}/sessions`).set(as).send(body)
const goal = (body: object) => request(app).put('/api/v2/journal/goals').set(auth).send(body)

it('starts weeks on Monday and months and years on the first', () => {
  expect((['day', 'week', 'month', 'year'] as const).map((p) => periodStart('2026-06-17', p))).toEqual(['2026-06-17', '2026-06-15', '2026-06-01', '2026-01-01'])
  expect(periodStart('2026-03-01', 'week')).toBe('2026-02-23')
})

it('logs reading by hand, with the pages, and moves the place on', async () => {
  const res = await log({ startedAt: '2026-06-16T19:00:00Z', minutes: 40, fromPage: 20, toPage: 50 })
  expect(res.status).toBe(201)
  expect(res.body).toMatchObject({ seconds: 2400, fromFraction: 0.1, toFraction: 0.25, pages: 30, kind: 'read' })
  expect((await latestEvents(userId, { holdingIds: [holdingId] }))[0].get('fraction')).toBe(0.25)
  expect(await ReadingSession.count({ where: { userId } })).toBe(1)
})

it('refuses times and pages that cannot be right', async () => {
  for (const body of [{ minutes: 0 }, { minutes: 2000 }, { minutes: 10, fromPage: 50, toPage: 20 }, { minutes: 10, startedAt: 'soon' }, { minutes: 10, startedAt: new Date(Date.now() + 3_600_000).toISOString() }, { minutes: 5, toPage: 900 }])
    expect((await log(body)).status, JSON.stringify(body)).toBe(400)
  expect(await ReadingSession.count({ where: { userId } })).toBe(1)
})

it('counts goals in minutes, pages, days and books over a day, week, month or year', async () => {
  await ReadingSession.create({ userId, holdingId, kind: 'read', startedAt: new Date('2026-06-02T10:00:00Z'), endedAt: new Date('2026-06-02T10:20:00Z'), seconds: 1200, fromFraction: 0, toFraction: 0.1 })
  await Read.create({ userId, workId, outcome: 'finished', finishedAt: new Date('2026-06-10T10:00:00Z') })
  for (const g of [{ metric: 'minutes', period: 'week', target: 100 }, { metric: 'pages', period: 'month', target: 300 }, { metric: 'days', period: 'week', target: 4 }, { metric: 'books', period: 'month', target: 2 }, { metric: 'minutes', target: 30 }])
    expect((await goal(g)).status).toBe(200)
  const got = await goalsWithProgress(userId, 'UTC', NOW)
  expect(Object.fromEntries(got.map((g) => [`${g.metric}/${g.period}`, g.progress]))).toEqual({ 'minutes/week': 40, 'pages/month': 50, 'days/week': 1, 'books/month': 1, 'minutes/day': 0 })
})

it('keeps one goal of each kind and period, and refuses ones that mean nothing', async () => {
  await goal({ metric: 'pages', period: 'month', target: 400 })
  const goals = (await request(app).get('/api/v2/journal/goals').set(auth)).body.goals
  expect(goals.filter((g: { metric: string }) => g.metric === 'pages').map((g: { target: number }) => g.target)).toEqual([400])
  expect((await goal({ metric: 'days', period: 'day', target: 1 })).status).toBe(400)
  expect((await goal({ metric: 'pages', period: 'decade', target: 1 })).status).toBe(400)
})

it('says how much a day finishes a book on time', async () => {
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)
  const path = `/api/v2/journal/works/${workId}`
  expect((await request(app).patch(path).set(auth).send({ finishBy: day(9) })).body.finishBy).toBe(day(9))
  const mine = (await request(app).get(path).set(auth)).body
  expect(mine.finishPlan).toEqual({ days: 10, percentLeft: 75, percentPerDay: 7.5, pagesPerDay: 15 })
  expect((await request(app).get(path).set(otherAuth)).body.finishBy).toBeNull()
  expect((await request(app).patch(path).set(auth).send({ finishBy: 'soon' })).status).toBe(400)
  expect((await request(app).patch(path).set(auth).send({ finishBy: null })).body.finishBy).toBeNull()
})

it('keeps why a book was put down', async () => {
  const res = await request(app).post(`/api/v2/journal/works/${workId}/reads`).set(auth).send({ outcome: 'dnf', finishedAt: '2026-06-01', note: '  Too slow for me  ' })
  expect(res.body.note).toBe('Too slow for me')
  const edited = await request(app).patch(`/api/v2/journal/reads/${res.body.id}`).set(auth).send({ finishedAt: '2026-06-02' })
  expect(edited.body.note).toBe('Too slow for me')
})
