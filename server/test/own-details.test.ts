import request from 'supertest'
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { Sequelize } from 'sequelize'
import { createApp } from '../src/app.js'
import { mergeWorks } from '../src/housekeeping/duplicates.js'
import { remindReaders } from '../src/journal/habits.js'
import { streaks } from '../src/journal/stats.js'
import { addWork } from '../src/library/catalog.js'
import { Edition, Holding, Library, Notification, ReadingSession, type Work } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let ana: { id: string; auth: Record<string, string> }
let bo: { id: string; auth: Record<string, string> }
let ids: string[]
let holding: string

const call = (method: 'get' | 'put', path: string, who: typeof ana, body?: object) => {
  const r = request(app)[method](`/api/v2${path}`).set(who.auth)
  return body ? r.send(body) : r
}
const details = (i: number) => `/journal/works/${ids[i]}/details`

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize)
  const lib = await Library.create({ name: 'Books', type: 'books', folders: ['/books'] })
  const add = async (title: string, copy: object) =>
    ((await addWork(sequelize, { title, contributors: [{ name: 'Ada Marsh', role: 'author' }], editions: [{ format: 'physical', holdings: [{ kind: 'physical', libraryId: lib.get('id') as string, ...copy }] }] })) as Work).get('id') as string
  ids = [await add('Low Water', { price: 12.5, currency: 'EUR', boughtOn: '2025-03-01' }), await add('High Ground', { price: 7.5, currency: 'EUR', boughtOn: '2026-01-10' }), await add('Mid Field', { price: 20, currency: 'USD' })]
  holding = (await Holding.findOne({ include: [{ model: Edition, as: 'edition', where: { workId: ids[0] } }] }))!.get('id') as string
  ana = await userWithToken('ana', 'user')
  bo = await userWithToken('bo', 'user')
})
afterAll(() => sequelize.close())

it('keeps what one person notes about a book, a part at a time', async () => {
  const first = await call('put', details(0), ana, { source: '  Aunt May ', status: 'Lent to me', heat: 2, tropes: ['Found family', 'found family', ' '], fields: { Bookclub: 'March', Empty: '' } })
  expect(first.status).toBe(200)
  expect(first.body).toEqual({ source: 'Aunt May', status: 'Lent to me', heat: 2, tropes: ['Found family'], fields: { Bookclub: 'March' }, thoughts: {} })
  const second = await call('put', details(0), ana, { thoughts: { stayed: 'The tide scene' }, status: null })
  expect(second.body).toMatchObject({ source: 'Aunt May', status: null, thoughts: { stayed: 'The tide scene' }, fields: { Bookclub: 'March' } })
  expect((await call('get', details(0), ana)).body).toEqual(second.body)
  expect((await call('get', details(0), bo)).body).toMatchObject({ source: null, fields: {}, tropes: [] })
})

it('turns away what it cannot keep', async () => {
  for (const body of [{ heat: 6 }, { heat: 1.5 }, { source: 5 }, { tropes: 'x' }, { fields: { a: 1 } }, { fields: Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`f${i}`, 'x'])) }]) expect((await call('put', details(0), ana, body)).status, JSON.stringify(body).slice(0, 40)).toBe(400)
  expect((await call('get', `/journal/works/${crypto.randomUUID()}/details`, ana)).status).toBe(404)
})

it('lists the values in use and the books under each', async () => {
  await call('put', details(0), ana, { status: 'To lend' })
  await call('put', details(1), ana, { status: 'to lend', source: 'Aunt May', fields: { Bookclub: 'April' } })
  await call('put', details(2), bo, { status: 'To lend' })
  const { body } = await call('get', '/journal/details', ana)
  expect(body.statuses).toHaveLength(1)
  expect(body.statuses[0].works.map((w: { title: string }) => w.title)).toEqual(['High Ground', 'Low Water'])
  expect(body.sources.map((s: { value: string }) => s.value)).toEqual(['Aunt May'])
  expect(body.tropes[0]).toMatchObject({ value: 'Found family', works: [{ id: ids[0] }] })
  expect(body.fields).toEqual([{ name: 'Bookclub', values: [{ value: 'April', works: [{ id: ids[1], title: 'High Ground' }] }, { value: 'March', works: [{ id: ids[0], title: 'Low Water' }] }] }])
})

it('adds up what copies cost, by currency and year', async () => {
  const { body } = await call('get', '/physical/spending', ana)
  expect(body.totals).toEqual([
    { currency: 'EUR', total: 20, copies: 2, years: [{ year: 2025, total: 12.5, copies: 1 }, { year: 2026, total: 7.5, copies: 1 }] },
    { currency: 'USD', total: 20, copies: 1, years: [{ year: null, total: 20, copies: 1 }] }
  ])
  const guest = await userWithToken('guest', 'guest')
  expect((await call('get', '/physical/spending', guest)).status).toBe(403)
})

it('makes a QR code that opens a book', async () => {
  const res = await call('get', `/works/${ids[0]}/qr`, ana)
  expect(res.status).toBe(200)
  expect(res.headers['content-type']).toContain('image/svg+xml')
  expect((res.body as Buffer).toString()).toContain('<svg')
  expect((await call('get', `/works/${crypto.randomUUID()}/qr`, ana)).status).toBe(404)
})

it('lets a streak run through rest days, without counting them', () => {
  const days = new Set(['2026-06-04', '2026-06-05', '2026-06-08'])
  expect(streaks(days, '2026-06-08')).toEqual({ current: 1, longest: 2 })
  // 6 and 7 June 2026 are a Saturday and a Sunday.
  expect(streaks(days, '2026-06-08', [6, 0])).toEqual({ current: 3, longest: 3 })
  expect(streaks(new Set(['2026-06-05']), '2026-06-07', [6, 0])).toEqual({ current: 1, longest: 1 })
  expect(streaks(new Set(), '2026-06-07', [0, 1, 2, 3, 4, 5, 6])).toEqual({ current: 0, longest: 0 })
})

it('reminds a person once on the days they chose, unless they have read', async () => {
  const saved = await call('put', '/journal/habits', ana, { remindAt: '20:30', remindDays: [1, 2], restDays: [0], tz: 'Europe/Madrid' })
  expect(saved.body).toEqual({ remindAt: '20:30', remindDays: [1, 2], restDays: [0], tz: 'Europe/Madrid' })
  expect((await call('put', '/journal/habits', ana, { remindAt: '25:00' })).status).toBe(400)
  expect((await call('put', '/journal/habits', ana, { restDays: [7] })).status).toBe(400)
  expect((await call('get', '/journal/habits', bo)).body).toEqual({ remindAt: null, remindDays: [0, 1, 2, 3, 4, 5, 6], restDays: [], tz: 'UTC' })

  const sent = () => Notification.count({ where: { userId: ana.id, event: 'reading.reminder' } })
  // Monday 8 June 2026: 18:20 UTC is 20:20 in Madrid.
  expect(await remindReaders(new Date('2026-06-08T18:20:00Z'))).toBe(0)
  expect(await remindReaders(new Date('2026-06-08T18:35:00Z'))).toBe(1)
  expect(await remindReaders(new Date('2026-06-08T18:50:00Z'))).toBe(0)
  expect(await sent()).toBe(1)
  // Tuesday: already read today.
  await ReadingSession.create({ userId: ana.id, holdingId: holding, kind: 'read', startedAt: new Date('2026-06-09T09:00:00Z'), endedAt: new Date('2026-06-09T09:20:00Z'), seconds: 1200, fromFraction: 0, toFraction: 0.1 })
  expect(await remindReaders(new Date('2026-06-09T18:35:00Z'))).toBe(0)
  // Wednesday was not chosen, and hours late is too late.
  expect(await remindReaders(new Date('2026-06-10T18:35:00Z'))).toBe(0)
  expect(await remindReaders(new Date('2026-06-15T21:45:00Z'))).toBe(0)
})

it('keeps notes when two entries for one book are merged', async () => {
  await mergeWorks(sequelize, ids[2], [ids[1]])
  expect((await call('get', details(2), ana)).body).toMatchObject({ source: 'Aunt May', fields: { Bookclub: 'April' } })
  expect((await call('get', details(2), bo)).body.status).toBe('To lend')
})
