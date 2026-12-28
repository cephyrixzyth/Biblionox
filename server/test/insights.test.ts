import request from 'supertest'
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { Sequelize } from 'sequelize'
import { createApp } from '../src/app.js'
import { insights } from '../src/journal/insights.js'
import { Edition, Holding, Library, Read, ReadingSession, Work, WorkGenre } from '../src/model/index.js'
import { addWork } from '../src/library/catalog.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let auth: Record<string, string>
let userId: string
let otherId: string
const works: Record<string, { workId: string; holdingId: string }> = {}

const sit = (book: string, at: string, minutes: number, kind = 'read', who = userId) =>
  ReadingSession.create({ userId: who, holdingId: works[book].holdingId, kind, startedAt: new Date(at), endedAt: new Date(new Date(at).getTime() + minutes * 60_000), seconds: minutes * 60, fromFraction: 0, toFraction: 0.1 })

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize)
  const lib = await Library.create({ name: 'Books', type: 'books', folders: ['/books'] })
  const add = async (title: string, author: string, language: string | null, releaseDate: string | null, format: 'ebook' | 'audiobook', genres: string[]) => {
    const w = (await addWork(sequelize, { title, language: language ?? undefined, contributors: [{ name: author, role: 'author' }], editions: [{ format, releaseDate: releaseDate ?? undefined, holdings: [{ kind: 'local', libraryId: lib.get('id') as string, files: [{ path: `/books/${title}.x` }] }] }] })) as Work
    const workId = w.get('id') as string
    for (const genre of genres) await WorkGenre.create({ workId, genre: genre.toLowerCase(), name: genre })
    works[title] = { workId, holdingId: (await Holding.findOne({ include: [{ model: Edition, as: 'edition', where: { workId } }] }))!.get('id') as string }
  }
  await add('Low Water', 'Ada Marsh', 'en', '1987-04-02', 'ebook', ['Mystery', 'Sea stories'])
  await add('Marea', 'Luz Vidal', 'es-MX', '1984', 'audiobook', ['Mystery'])
  await add('Blank', 'Ada Marsh', null, null, 'ebook', [])
  const u = await userWithToken('reader', 'user')
  userId = u.id
  auth = u.auth
  otherId = (await userWithToken('neighbour', 'user')).id
  await sit('Low Water', '2026-06-02T21:00:00Z', 60)
  await sit('Low Water', '2026-06-03T21:30:00Z', 30)
  await sit('Marea', '2026-06-03T08:00:00Z', 45, 'listen')
  await sit('Blank', '2026-05-30T08:00:00Z', 200)
  await sit('Low Water', '2026-06-05T08:00:00Z', 500, 'read', otherId)
  await Read.create({ userId, workId: works['Low Water'].workId, outcome: 'finished', finishedAt: new Date('2026-06-03T22:00:00Z') })
  await Read.create({ userId, workId: works.Marea.workId, outcome: 'dnf', finishedAt: new Date('2026-06-04T22:00:00Z') })
})
afterAll(() => sequelize.close())

const june = (tz = 'UTC') => insights(userId, { from: '2026-06-01', to: '2026-06-30', tz })

it('splits time and finished books by genre, author, language, decade and format', async () => {
  const { groups } = await june()
  expect(groups.genre).toEqual([
    { name: 'Mystery', seconds: 8100, finished: 1 },
    { name: 'Sea stories', seconds: 5400, finished: 1 }
  ])
  expect(groups.author.map((g) => [g.name, g.seconds])).toEqual([['Ada Marsh', 5400], ['Luz Vidal', 2700]])
  expect(groups.language.map((g) => g.name)).toEqual(['en', 'es'])
  expect(groups.decade).toEqual([{ name: '1980', seconds: 8100, finished: 1 }])
  expect(groups.format.map((g) => g.name)).toEqual(['ebook', 'audiobook'])
})

it("says when reading happens, by the person's own clock", async () => {
  const utc = await june()
  expect(utc.hours[21]).toBe(5400)
  expect(utc.hours).toHaveLength(24)
  // 2 June 2026 is a Tuesday. Weeks start on Monday.
  expect(utc.weekdays).toEqual([0, 3600, 4500, 0, 0, 0, 0])
  expect((await june('Asia/Tokyo')).hours[6]).toBe(5400)
})

it('keeps the finished books with their days, and compares with the time before', async () => {
  const r = await june()
  expect(r.finished).toEqual([{ workId: works['Low Water'].workId, title: 'Low Water', authors: ['Ada Marsh'], date: '2026-06-03' }])
  expect(r.totals).toEqual({ seconds: 8100, activeDays: 2, finished: 1 })
  expect(r.before).toEqual({ seconds: 12_000, activeDays: 1, finished: 0 })
})

it('finds personal records across all time', async () => {
  const { records } = await june()
  expect(records.bestDay).toEqual({ date: '2026-05-30', seconds: 12_000 })
  expect(records.longestSitting).toMatchObject({ seconds: 12_000, title: 'Blank', date: '2026-05-30' })
  expect(records.bestMonth).toEqual({ month: '2026-06', finished: 1 })
})

it('answers over the API, for the person asking only', async () => {
  const get = (q: string, as: object = auth) => request(app).get(`/api/v2/journal/insights?${q}`).set(as)
  const ok = await get('from=2026-06-01&to=2026-06-30&tz=UTC')
  expect(ok.status).toBe(200)
  expect(ok.body.totals.seconds).toBe(8100)
  for (const q of ['from=2026-06-30&to=2026-06-01', 'from=june&to=july', 'from=2026-02-31&to=2026-03-02', 'from=1900-01-01&to=2026-01-01']) expect((await get(q)).status, q).toBe(400)
  expect((await request(app).get('/api/v2/journal/insights?from=2026-06-01&to=2026-06-30')).status).toBe(401)
})
