import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { streaks } from '../src/journal/stats.js'
import { upsertRead } from '../src/journal/service.js'
import { addWork } from '../src/library/catalog.js'
import { recordProgress } from '../src/library/progress.js'
import { Edition, Holding, Library, ProgressEvent, Read, ReadingSession, Work } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let auth: Record<string, string>
let otherAuth: Record<string, string>
let userId = ''
const ids: Record<string, string> = {}

async function holdingOf(title: string) {
  const h = await Holding.findOne({ include: [{ model: Edition, as: 'edition', where: { workId: ids[title] } }] })
  return h!.get('id') as string
}
const at = (iso: string) => new Date(iso)

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize)
  const lib = await Library.create({ name: 'Books', type: 'books', folders: ['/books'] })
  const libraryId = lib.get('id') as string
  const book = async (title: string, format: 'ebook' | 'audiobook', author: string) => {
    const w = await addWork(sequelize, {
      title,
      contributors: [{ name: author, role: 'author' }],
      editions: [{ format, holdings: [{ kind: 'local', libraryId, files: [{ path: `/books/${title}.${format === 'ebook' ? 'epub' : 'mp3'}` }] }] }]
    })
    ids[title] = (w as Work).get('id') as string
  }
  await book('Orbit Notes', 'ebook', 'Ada Example')
  await book('Harbor Signal', 'audiobook', 'Sam Reader')
  await book('Quiet Fields', 'ebook', 'Ada Example')
  const u = await userWithToken('reader', 'user')
  userId = u.id
  auth = u.auth
  otherAuth = (await userWithToken('neighbour', 'user')).auth
})
afterAll(() => sequelize.close())

describe('sittings and read-throughs from progress', () => {
  it('makes one sitting and one read-through when two saves arrive at once', async () => {
    const h = await holdingOf('Quiet Fields')
    await Promise.all([
      recordProgress({ userId, holdingId: h, fraction: 0.01, device: 'web', at: at('2026-05-01T08:00:00Z') }),
      recordProgress({ userId, holdingId: h, fraction: 0.02, device: 'phone', at: at('2026-05-01T08:00:30Z') }),
      recordProgress({ userId, holdingId: h, fraction: 0.03, device: 'web', at: at('2026-05-01T08:01:00Z') })
    ])
    expect(await ReadingSession.count({ where: { userId, holdingId: h } })).toBe(1)
    expect(await Read.count({ where: { userId, workId: ids['Quiet Fields'] } })).toBe(1)
    const sitting = (await ReadingSession.findOne({ where: { userId, holdingId: h } }))!
    expect(sitting.get('seconds')).toBe(60)
    // Leave nothing behind for the tests below, which count this book's rows.
    await ReadingSession.destroy({ where: { userId, holdingId: h } })
    await Read.destroy({ where: { userId, workId: ids['Quiet Fields'] } })
    await ProgressEvent.destroy({ where: { userId, holdingId: h } })
  })

  it('keeps one sitting when the saves are stored out of order', async () => {
    const h = await holdingOf('Quiet Fields')
    // The last one made gets there first, then the first, then the one in between.
    await recordProgress({ userId, holdingId: h, fraction: 0.03, device: 'web', at: at('2026-05-02T08:01:00Z') })
    await recordProgress({ userId, holdingId: h, fraction: 0.01, device: 'web', at: at('2026-05-02T08:00:00Z') })
    await recordProgress({ userId, holdingId: h, fraction: 0.02, device: 'phone', at: at('2026-05-02T08:00:30Z') })
    const sittings = await ReadingSession.findAll({ where: { userId, holdingId: h } })
    expect(sittings).toHaveLength(1)
    expect(sittings[0].get('seconds')).toBe(60)
    expect(Number(sittings[0].get('fromFraction'))).toBeCloseTo(0.01)
    expect(Number(sittings[0].get('toFraction'))).toBeCloseTo(0.03)
    expect(await Read.count({ where: { userId, workId: ids['Quiet Fields'] } })).toBe(1)
    await ReadingSession.destroy({ where: { userId, holdingId: h } })
    await Read.destroy({ where: { userId, workId: ids['Quiet Fields'] } })
    await ProgressEvent.destroy({ where: { userId, holdingId: h } })
  })

  it('joins positions a few minutes apart into one sitting and splits after a long gap', async () => {
    const h = await holdingOf('Orbit Notes')
    await recordProgress({ userId, holdingId: h, fraction: 0.1, device: 'web', at: at('2026-03-02T20:00:00Z') })
    await recordProgress({ userId, holdingId: h, fraction: 0.15, device: 'web', at: at('2026-03-02T20:05:00Z') })
    await recordProgress({ userId, holdingId: h, fraction: 0.2, device: 'web', at: at('2026-03-02T20:12:00Z') })
    // An hour later: a new sitting.
    await recordProgress({ userId, holdingId: h, fraction: 0.25, device: 'KOReader', at: at('2026-03-02T21:30:00Z') })
    await recordProgress({ userId, holdingId: h, fraction: 0.3, device: 'KOReader', at: at('2026-03-02T21:40:00Z') })
    const sessions = await ReadingSession.findAll({ where: { userId, holdingId: h }, order: [['startedAt', 'ASC']] })
    expect(sessions.map((s) => [s.get('seconds'), s.get('kind'), s.get('fromFraction'), s.get('toFraction'), s.get('device')])).toEqual([
      [720, 'read', 0.1, 0.2, 'web'],
      [600, 'read', 0.25, 0.3, 'KOReader']
    ])
    const reads = await Read.findAll({ where: { userId, workId: ids['Orbit Notes'] } })
    expect(reads.map((r) => [r.get('outcome'), r.get('source')])).toEqual([['reading', 'progress']])
  })

  it('closes the read-through on a finish, and a re-read opens a new one', async () => {
    const h = await holdingOf('Harbor Signal')
    await recordProgress({ userId, holdingId: h, fraction: 0.5, at: at('2026-03-03T08:00:00Z') })
    await recordProgress({ userId, holdingId: h, fraction: 1, finished: true, at: at('2026-03-03T08:09:00Z') })
    // A late sync of the final position doesn't start a re-read.
    await recordProgress({ userId, holdingId: h, fraction: 1, at: at('2026-03-03T09:00:00Z') })
    await recordProgress({ userId, holdingId: h, fraction: 0.02, at: at('2026-06-01T08:00:00Z') })
    const reads = await Read.findAll({ where: { userId, workId: ids['Harbor Signal'] }, order: [['createdAt', 'ASC']] })
    expect(reads.map((r) => r.get('outcome'))).toEqual(['finished', 'reading'])
    expect((reads[0].get('finishedAt') as Date).toISOString()).toBe('2026-03-03T08:09:00.000Z')
    const s = await ReadingSession.findOne({ where: { userId, holdingId: h }, order: [['startedAt', 'ASC']] })
    expect(s!.get('kind')).toBe('listen')
  })

  it('keeps the time a position was reached when an offline save arrives later', async () => {
    const h = await holdingOf('Quiet Fields')
    const now = Date.now()
    await request(app).post('/api/v2/progress').set(auth).send({ holdingId: h, fraction: 0.6, at: new Date(now - 60_000).toISOString() }).expect(201)
    // Queued on another device an hour ago, sent only now: it mustn't replace the newer place.
    await request(app).post('/api/v2/progress').set(auth).send({ holdingId: h, fraction: 0.2, at: new Date(now - 3_600_000).toISOString() }).expect(201)
    const work = await request(app).get(`/api/v2/works/${ids['Quiet Fields']}`).set(auth)
    expect(work.body.progress[h].fraction).toBe(0.6)
    // A time in the future is taken as now.
    const res = await request(app).post('/api/v2/progress').set(auth).send({ holdingId: h, fraction: 0.61, at: '2999-01-01T00:00:00Z' })
    expect(new Date(res.body.at).getTime()).toBeLessThan(now + 120_000)
    await ProgressEvent.destroy({ where: { holdingId: h } })
    await ReadingSession.destroy({ where: { holdingId: h } })
    await Read.destroy({ where: { workId: ids['Quiet Fields'] } })
  })

  it('saves nothing when reading incognito', async () => {
    const h = await holdingOf('Quiet Fields')
    const res = await request(app).post('/api/v2/progress').set(auth).set('X-Incognito', '1').send({ holdingId: h, fraction: 0.5 })
    expect(res.status).toBe(202)
    expect(await ReadingSession.count({ where: { holdingId: h } })).toBe(0)
    const work = await request(app).get(`/api/v2/works/${ids['Quiet Fields']}`).set(auth)
    expect(work.body.progress).toEqual({})
  })
})

describe('journal API', () => {
  it('sets status, rating, review and favourite, and the library filters and sorts by them', async () => {
    const quiet = ids['Quiet Fields']
    const res = await request(app).patch(`/api/v2/journal/works/${quiet}`).set(auth).send({ status: 'want', rating: 4.5, favourite: true, review: '  Calm and kind. ' })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ status: 'want', rating: 4.5, favourite: true, review: 'Calm and kind.' })
    expect((await request(app).patch(`/api/v2/journal/works/${quiet}`).set(auth).send({ rating: 4.3 })).status).toBe(400)
    expect((await request(app).patch(`/api/v2/journal/works/${quiet}`).set(auth).send({ status: 'loved' })).status).toBe(400)
    await request(app).patch(`/api/v2/journal/works/${ids['Orbit Notes']}`).set(auth).send({ rating: 3 })

    const list = async (q: string) => (await request(app).get(`/api/v2/works?${q}`).set(auth)).body.works.map((w: { title: string }) => w.title)
    expect(await list('status=want')).toEqual(['Quiet Fields'])
    expect(await list('favourite=true')).toEqual(['Quiet Fields'])
    expect(await list('minRating=4')).toEqual(['Quiet Fields'])
    expect(await list('sort=rating')).toEqual(['Quiet Fields', 'Orbit Notes', 'Harbor Signal'])
    // A status set by hand isn't also counted as unread.
    expect(await list('status=unread')).toEqual([])
    expect(await list('status=reading')).toEqual(['Harbor Signal', 'Orbit Notes'])
    const cards = (await request(app).get('/api/v2/works?favourite=true').set(auth)).body.works
    expect(cards[0].mine).toEqual({ status: 'want', rating: 4.5, favourite: true })

    // Starting the book clears "want to read".
    await recordProgress({ userId, holdingId: await holdingOf('Quiet Fields'), fraction: 0.05 })
    expect((await request(app).get(`/api/v2/journal/works/${quiet}`).set(auth)).body.status).toBeNull()
  })

  it('adds, edits and removes read-throughs by hand, and counts re-reads', async () => {
    const orbit = ids['Orbit Notes']
    const add = await request(app).post(`/api/v2/journal/works/${orbit}/reads`).set(auth).send({ outcome: 'finished', startedAt: '2019-01-02', finishedAt: '2019-02-01' })
    expect(add.status).toBe(201)
    expect((await request(app).post(`/api/v2/journal/works/${orbit}/reads`).set(auth).send({ outcome: 'finished', startedAt: '2019-03-02', finishedAt: '2019-02-01' })).status).toBe(400)
    let j = (await request(app).get(`/api/v2/journal/works/${orbit}`).set(auth)).body
    expect(j.timesRead).toBe(1)
    expect(j.reads).toHaveLength(2)
    const edit = await request(app).patch(`/api/v2/journal/reads/${add.body.id}`).set(auth).send({ outcome: 'dnf' })
    expect(edit.body.outcome).toBe('dnf')
    // Someone else can't touch it.
    expect((await request(app).delete(`/api/v2/journal/reads/${add.body.id}`).set(otherAuth)).status).toBe(404)
    expect((await request(app).delete(`/api/v2/journal/reads/${add.body.id}`).set(auth)).status).toBe(204)
    j = (await request(app).get(`/api/v2/journal/works/${orbit}`).set(auth)).body
    expect(j.timesRead).toBe(0)
  })

  it('upserts imported read-throughs by source and external id', async () => {
    const workId = ids['Quiet Fields']
    await upsertRead({ userId, workId, outcome: 'finished', finishedAt: at('2025-05-05T12:00:00Z'), source: 'csv-test', externalId: 'row-1' })
    await upsertRead({ userId, workId, outcome: 'finished', finishedAt: at('2025-05-06T12:00:00Z'), source: 'csv-test', externalId: 'row-1' })
    const rows = await Read.findAll({ where: { userId, source: 'csv-test' } })
    expect(rows).toHaveLength(1)
    expect((rows[0].get('finishedAt') as Date).toISOString().slice(0, 10)).toBe('2025-05-06')
  })

  it("shows other people's reviews but not private ones", async () => {
    const quiet = ids['Quiet Fields']
    await request(app).patch(`/api/v2/journal/works/${quiet}`).set(otherAuth).send({ rating: 2, review: 'Not for me' })
    let j = (await request(app).get(`/api/v2/journal/works/${quiet}`).set(auth)).body
    expect(j.others).toEqual([expect.objectContaining({ username: 'neighbour', rating: 2, review: 'Not for me' })])
    await request(app).patch(`/api/v2/journal/works/${quiet}`).set(otherAuth).send({ private: true })
    j = (await request(app).get(`/api/v2/journal/works/${quiet}`).set(auth)).body
    expect(j.others).toEqual([])
  })
})

describe('stats, year in review and goals', () => {
  it('counts streaks across days', () => {
    expect(streaks(new Set(['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-10', '2026-01-11']), '2026-01-11')).toEqual({ current: 2, longest: 3 })
    expect(streaks(new Set(['2026-01-09', '2026-01-10']), '2026-01-11')).toEqual({ current: 2, longest: 2 })
    expect(streaks(new Set(['2026-01-08']), '2026-01-11')).toEqual({ current: 0, longest: 1 })
  })

  it('reports a year: books, time, months and authors, in the reader\'s time zone', async () => {
    const res = await request(app).get('/api/v2/journal/year/2026?tz=Europe/London').set(auth)
    expect(res.status).toBe(200)
    expect(res.body.totals).toMatchObject({ books: 1, readSeconds: 1320, listenSeconds: 540 })
    expect(res.body.finished.map((f: { title: string }) => f.title)).toEqual(['Harbor Signal'])
    expect(res.body.busiestMonth).toBe(3)
    expect(res.body.topAuthors).toEqual([{ name: 'Sam Reader', books: 1 }])
    expect(res.body.months[2]).toEqual({ month: 3, seconds: 1860, finished: 1 })
  })

  it('reports daily time for a range with the top books', async () => {
    const res = await request(app).get('/api/v2/journal/stats?days=3660&tz=UTC').set(auth)
    expect(res.status).toBe(200)
    const march2 = res.body.days.find((d: { date: string }) => d.date === '2026-03-02')
    expect(march2).toEqual({ date: '2026-03-02', readSeconds: 1320, listenSeconds: 0 })
    expect(res.body.topBooks[0]).toMatchObject({ title: 'Orbit Notes', seconds: 1320, authors: ['Ada Example'] })
    expect(res.body.finishedByYear).toContainEqual({ year: 2026, count: 1 })
  })

  it('sets goals and reports progress against them', async () => {
    expect((await request(app).put('/api/v2/journal/goals').set(auth).send({ metric: 'books', year: 2026, target: 0 })).status).toBe(400)
    await request(app).put('/api/v2/journal/goals').set(auth).send({ metric: 'books', year: 2026, target: 12 })
    await request(app).put('/api/v2/journal/goals').set(auth).send({ metric: 'books', year: 2026, target: 24 })
    await request(app).put('/api/v2/journal/goals').set(auth).send({ metric: 'minutes', target: 30 })
    const goals = (await request(app).get('/api/v2/journal/goals?tz=UTC').set(auth)).body.goals
    expect(goals.map((g: { metric: string; target: number; progress: number }) => [g.metric, g.target, g.progress])).toEqual([
      ['books', 24, 1],
      ['minutes', 30, 0]
    ])
  })

  it('lists sittings for one book and lets a mistaken one be removed', async () => {
    const res = await request(app).get(`/api/v2/journal/sessions?workId=${ids['Orbit Notes']}`).set(auth)
    expect(res.body.sessions.map((s: { seconds: number }) => s.seconds)).toEqual([600, 720])
    expect(res.body.sessions[0]).toMatchObject({ title: 'Orbit Notes', format: 'ebook', device: 'KOReader' })
    expect((await request(app).delete(`/api/v2/journal/sessions/${res.body.sessions[0].id}`).set(otherAuth)).status).toBe(404)
    expect((await request(app).delete(`/api/v2/journal/sessions/${res.body.sessions[0].id}`).set(auth)).status).toBe(204)
  })
})
