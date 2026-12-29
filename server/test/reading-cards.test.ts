import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { goalCard, weekCard } from '../src/journal/cards.js'
import { upsertRead } from '../src/journal/service.js'
import { addWork } from '../src/library/catalog.js'
import { Edition, Holding, Library, ReadingGoal, ReadingSession, User, Work } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let me: Awaited<ReturnType<typeof userWithToken>>
const ids: Record<string, string> = {}
const holding: Record<string, string> = {}
const now = new Date('2026-07-02T12:00:00Z')

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize)
  const libraryId = (await Library.create({ name: 'Books', type: 'books', folders: ['/books'] })).get('id') as string
  for (const [title, position] of [['Low Tide', '1'], ['High Tide', '4'], ['Ebb', '7'], ['Alone', null]] as const) {
    const w = await addWork(sequelize, {
      title,
      series: position ? [{ name: 'The Shore', position }] : [],
      editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId, files: [{ path: `/books/${title}.epub` }] }] }]
    })
    ids[title] = w.get('id') as string
    holding[title] = (await Holding.findOne({ include: [{ model: Edition, as: 'edition', where: { workId: ids[title] } }] }))!.get('id') as string
  }
  me = await userWithToken('reader', 'user')
})
afterAll(() => sequelize.close())

const sitting = (title: string, at: string | Date, seconds: number) =>
  ReadingSession.create({ userId: me.id, holdingId: holding[title], kind: 'read', startedAt: new Date(at), endedAt: new Date(new Date(at).getTime() + seconds * 1000), seconds, startFraction: 0, endFraction: 0.1 })
const get = (path: string) => request(app).get(`/api/v2${path}`).set(me.auth).expect(200)
const rows = async () => (await get('/home')).body.rows.map((r: { id: string }) => r.id)

describe('reading cards on Home', () => {
  it('stay away until there is something to show', async () => {
    expect(await rows()).not.toEqual(expect.arrayContaining(['week']))
    expect(await rows()).not.toEqual(expect.arrayContaining(['goal']))
    expect(await rows()).not.toEqual(expect.arrayContaining(['series-gaps']))
    expect((await get('/journal/cards/goal')).body).toEqual({ goal: null, works: [] })
    expect((await get('/journal/cards/week')).body).toMatchObject({ seconds: 0, lastWeek: 0, works: [] })
    expect((await get('/journal/cards/series-gaps')).body).toEqual({ series: [], works: [] })
  })

  it('show the goal with this year’s books and where the pace ends', async () => {
    await ReadingGoal.create({ userId: me.id, metric: 'books', year: 2026, target: 10 })
    await upsertRead({ userId: me.id, workId: ids.Alone, source: 'manual', outcome: 'finished', startedAt: null, finishedAt: new Date('2026-02-01T10:00:00Z') })
    await upsertRead({ userId: me.id, workId: ids['Low Tide'], source: 'manual', outcome: 'finished', startedAt: null, finishedAt: new Date('2026-06-01T10:00:00Z') })
    // Still 2025 in New York, already 2026 in UTC.
    await upsertRead({ userId: me.id, workId: ids.Ebb, source: 'manual', outcome: 'finished', startedAt: null, finishedAt: new Date('2026-01-01T02:00:00Z') })
    const card = (await goalCard(me.id, 'America/New_York', now))!
    // Day 183 of 365 with two read.
    expect(card).toEqual({ year: 2026, target: 10, progress: 2, pace: 4, workIds: [ids['Low Tide'], ids.Alone] })
    expect((await goalCard(me.id, 'UTC', now))!.progress).toBe(3)
    expect((await goalCard(me.id, 'UTC', new Date('2026-01-05T12:00:00Z')))!.pace).toBeNull()
  })

  it('show the last seven days against the seven before', async () => {
    await sitting('Alone', '2026-07-02T09:00:00Z', 600)
    await sitting('Low Tide', '2026-07-02T10:00:00Z', 1200)
    await sitting('Alone', '2026-06-26T10:00:00Z', 300)
    await sitting('Alone', '2026-06-25T10:00:00Z', 900)
    await sitting('Alone', '2026-06-18T10:00:00Z', 5000)
    const week = await weekCard(me.id, 'UTC', now)
    expect([week.seconds, week.lastWeek]).toEqual([2100, 900])
    expect(week.days.map((d) => d.date)).toEqual(['2026-06-26', '2026-06-27', '2026-06-28', '2026-06-29', '2026-06-30', '2026-07-01', '2026-07-02'])
    expect(week.days[6]).toEqual({ date: '2026-07-02', seconds: 1800, workIds: [ids['Low Tide'], ids.Alone] })
    await sitting('Alone', new Date(Date.now() - 3600_000), 60)
    expect(await rows()).toContain('week')
    expect((await get('/journal/cards/week')).body.works.map((w: { title: string }) => w.title)).toContain('Alone')
  })

  it('show holes in series read from, never a book someone may not see', async () => {
    const { series, works } = (await get('/journal/cards/series-gaps')).body
    expect(series).toMatchObject([{ name: 'The Shore', gaps: [2, 3, 5, 6], places: [{ workId: ids['Low Tide'] }, { missing: 2 }, { missing: 3 }, { workId: ids['High Tide'] }, { missing: 5 }, { missing: 6 }, { workId: ids.Ebb }] }])
    expect(works).toHaveLength(3)
    expect(await rows()).toContain('series-gaps')

    await Work.update({ ageRating: 18 }, { where: { id: ids['High Tide'] } })
    await User.update({ maxAgeRating: 12 }, { where: { id: me.id } })
    const kept = (await get('/journal/cards/series-gaps')).body
    expect(kept.series[0].gaps).toEqual([2, 3, 5, 6])
    expect(JSON.stringify(kept)).not.toContain(ids['High Tide'])
    await User.update({ maxAgeRating: null }, { where: { id: me.id } })
  })
})
