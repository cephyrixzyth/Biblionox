import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { Annotation, Edition, Holding, Read, ReadingSession, ReadingShelf, ReadingShelfItem, Work, WorkUserState } from '../src/model/index.js'
import { recordProgress } from '../src/library/progress.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let me: { id: string; auth: Record<string, string> }
let other: { id: string; auth: Record<string, string> }
let workId = ''
let holdingId = ''

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize)
  const w = await addWork(sequelize, { title: 'Low Water', editions: [{ format: 'ebook', pageCount: 200, holdings: [{ kind: 'local', files: [{ path: '/books/low.epub' }] }] }] })
  workId = (w as Work).get('id') as string
  holdingId = (await Holding.findOne({ include: [{ model: Edition, as: 'edition', where: { workId } }] }))!.get('id') as string
  me = await userWithToken('reader', 'user')
  other = await userWithToken('neighbour', 'user')
})
afterAll(() => sequelize.close())

it('hands over everything a person made here, and nothing of anyone else or secret', async () => {
  await WorkUserState.create({ userId: me.id, workId, rating: 4.5, review: 'Salty.' })
  await WorkUserState.create({ userId: other.id, workId, review: 'Not for you to see' })
  await Read.create({ userId: me.id, workId, outcome: 'finished', source: 'manual', finishedAt: new Date('2026-05-01T00:00:00Z') })
  await Annotation.create({ userId: me.id, workId, holdingId, kind: 'highlight', source: 'reader', externalKey: 'tide', text: 'The tide turned.' })
  await recordProgress({ userId: me.id, holdingId, fraction: 0.4 })
  const shelf = await ReadingShelf.create({ userId: me.id, name: 'Sea', kind: 'manual' })
  await ReadingShelfItem.create({ shelfId: shelf.get('id'), workId })

  const res = await request(app).get('/api/v2/account/export').set(me.auth)
  expect(res.status).toBe(200)
  expect(res.headers['content-disposition']).toMatch(/^attachment; filename="biblionox-\d{4}-\d\d-\d\d\.json"$/)
  const got = res.body
  expect(got.person).toBe('reader')
  expect(got.books[0]).toMatchObject({ title: 'Low Water', rating: 4.5, review: 'Salty.' })
  // Oldest first, whatever order the database keeps them in.
  expect(got.reads).toMatchObject([
    { title: 'Low Water', outcome: 'finished' },
    { title: 'Low Water', outcome: 'reading' }
  ])
  expect(got.highlights[0]).toMatchObject({ title: 'Low Water', text: 'The tide turned.' })
  expect(got.places[0]).toMatchObject({ title: 'Low Water', fraction: 0.4 })
  expect(got.shelves[0]).toMatchObject({ name: 'Sea', books: ['Low Water'] })
  expect(JSON.stringify(got)).not.toMatch(/Not for you|hash|token|credential|secret/i)
  expect((await request(app).get('/api/v2/account/export')).status).toBe(401)
})

it('tells how fast a person reads, once there is enough to go on', async () => {
  const speed = () => request(app).get('/api/v2/journal/speed').set(me.auth)
  expect((await speed()).body).toEqual({ wordsPerMinute: null, pagesPerHour: null, hours: 0 })
  // An hour for a quarter of a 200-page book: 50 pages an hour.
  await ReadingSession.create({ userId: me.id, holdingId, kind: 'read', startedAt: new Date('2026-05-01T10:00:00Z'), endedAt: new Date('2026-05-01T11:00:00Z'), seconds: 3600, fromFraction: 0, toFraction: 0.25 })
  expect((await speed()).body).toEqual({ wordsPerMinute: 250, pagesPerHour: 50, hours: 1 })
})
