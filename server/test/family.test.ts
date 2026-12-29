import { writeFileSync } from 'node:fs'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { limitNow } from '../src/family/limits.js'
import { addWork } from '../src/library/catalog.js'
import { recordProgress } from '../src/library/progress.js'
import { File, Holding, Library, ReadingSession, type User } from '../src/model/index.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

const sequelize = await freshDatabase()
const app = createApp(sequelize)
const dir = tempDir('family')
type Person = Awaited<ReturnType<typeof userWithToken>>
let admin: Person, child: Person, adult: Person
let fileId = ''
let holdingId = ''
const v2 = '/api/v2'
const get = (url: string, who: Person) => request(app).get(`${v2}${url}`).set(who.auth)

beforeAll(async () => {
  admin = await userWithToken('admin', 'admin')
  child = await userWithToken('sprout', 'user')
  adult = await userWithToken('adult', 'user')
  await (child.user as User).update({ maxAgeRating: 10, includeUnrated: true })
  const lib = await Library.create({ name: 'Books', type: 'books', folders: [dir] })
  const file = path.join(dir, 'sea.txt')
  writeFileSync(file, 'The sea was calm.')
  await addWork(sequelize, { title: 'The Calm Sea', editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId: lib.get('id'), files: [{ path: file }] }] }] } as never)
  fileId = (await File.findOne())!.get('id') as string
  holdingId = (await Holding.findOne())!.get('id') as string
})
afterAll(() => sequelize.close())

const rules = { dailyMinutes: 30, quietFrom: '20:00', quietTo: '07:00', tz: 'America/Chicago' }

describe('limits', () => {
  it('knows bedtime, the time used up, and what is left', () => {
    // 21:00, 06:59 and 07:00 in Chicago.
    expect(limitNow(rules, 0, new Date('2026-07-02T02:00:00Z'))).toMatchObject({ stop: 'bedtime', until: '07:00' })
    expect(limitNow(rules, 0, new Date('2026-07-02T11:59:00Z')).stop).toBe('bedtime')
    expect(limitNow(rules, 600, new Date('2026-07-02T12:00:00Z'))).toMatchObject({ stop: null, minutesLeft: 20 })
    expect(limitNow(rules, 1800, new Date('2026-07-02T18:00:00Z'))).toMatchObject({ stop: 'time', minutesLeft: 0 })
    expect(limitNow({ ...rules, dailyMinutes: null, quietFrom: null, quietTo: null }, 99999, new Date())).toMatchObject({ stop: null, minutesLeft: null })
  })

  it('are set by an admin, for an account with an age limit only', async () => {
    const put = (who: Person, id: string, body: object) => request(app).put(`${v2}/family/${id}/limits`).set(who.auth).send(body)
    expect((await put(child, child.id, rules)).status).toBe(403)
    expect((await put(admin, adult.id, rules)).status).toBe(404)
    expect((await put(admin, child.id, { dailyMinutes: 0 })).status).toBe(400)
    expect((await put(admin, child.id, { quietFrom: '20:00', quietTo: null })).status).toBe(400)
    expect((await put(admin, child.id, { dailyMinutes: 30, quietFrom: null, quietTo: null, tz: 'UTC' })).body).toEqual({ dailyMinutes: 30, quietFrom: null, quietTo: null, tz: 'UTC' })
  })

  it('close the books on the server once the time is used', async () => {
    expect((await get(`/files/${fileId}`, child)).status).toBe(200)
    expect((await get('/me/limits', child)).body).toMatchObject({ stop: null, minutesLeft: 30, dailyMinutes: 30 })
    await ReadingSession.create({ userId: child.id, holdingId, kind: 'read', startedAt: new Date(), endedAt: new Date(), seconds: 1800 })
    const shut = await get(`/files/${fileId}`, child)
    expect(shut.status).toBe(403)
    expect(shut.body).toMatchObject({ code: 'reading-limit' })
    expect((await get('/me/limits', child)).body.stop).toBe('time')
    // Other people read on.
    expect((await get(`/files/${fileId}`, adult)).status).toBe(200)
    expect((await get('/me/limits', adult)).body).toMatchObject({ stop: null, minutesLeft: null })
    expect((await request(app).get(`${v2}/files/${fileId}`)).status).toBe(401)
  })
})

describe("a child's reading", () => {
  it('shows to an admin, without anyone else in it', async () => {
    await recordProgress({ userId: child.id, holdingId, fraction: 0.4 })
    expect((await get('/family', child)).status).toBe(403)
    const { body } = await get('/family', admin)
    expect(body.children.map((c: { username: string }) => c.username)).toEqual(['sprout'])
    expect(body.children[0]).toMatchObject({ minutesToday: 30, minutesWeek: 30, finishedWeek: 0, limits: { dailyMinutes: 30 } })
    expect(body.children[0].reading).toEqual([{ workId: expect.any(String), title: 'The Calm Sea', fraction: 0.4 }])
  })
})

describe('stickers', () => {
  it('are given by an admin with a few words, and seen once', async () => {
    const give = (who: Person, id: string, body: object) => request(app).post(`${v2}/family/${id}/stickers`).set(who.auth).send(body)
    expect((await give(child, child.id, { picture: '⭐' })).status).toBe(403)
    expect((await give(admin, child.id, { picture: '<b>' })).status).toBe(400)
    expect((await give(admin, adult.id, { picture: '⭐' })).status).toBe(404)
    const made = await give(admin, child.id, { picture: '⭐', note: 'Well read!' })
    expect(made.status).toBe(201)
    const mine = await get('/stickers', child)
    expect(mine.body.stickers).toEqual([{ id: made.body.id, picture: '⭐', note: 'Well read!', from: 'admin', at: expect.any(String), isNew: true }])
    await request(app).post(`${v2}/stickers/seen`).set(child.auth).expect(204)
    expect((await get('/stickers', child)).body.stickers[0].isNew).toBe(false)
    expect((await get('/stickers', adult)).body.stickers).toEqual([])
    expect((await get('/family', admin)).body.children[0].stickers).toHaveLength(1)
    await request(app).delete(`${v2}/family/${child.id}/stickers/${made.body.id}`).set(admin.auth).expect(204)
    expect((await get('/stickers', child)).body.stickers).toEqual([])
  })
})
