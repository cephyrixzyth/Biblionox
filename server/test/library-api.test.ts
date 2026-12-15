import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { hashPassword, resetSigningKeyCache } from '../src/auth/index.js'
import { createSequelize } from '../src/db/index.js'
import { migrator } from '../src/db/migrate.js'
import { addWork } from '../src/library/catalog.js'
import { latestEvents } from '../src/library/progress.js'
import { initModels, Library, ProgressEvent, User, Work } from '../src/model/index.js'

const sequelize = createSequelize()
initModels(sequelize)
const app = createApp(sequelize)
const dir = mkdtempSync(path.join(tmpdir(), 'books-'))
let token = ''
let libraryId = ''

beforeAll(async () => {
  const umzug = migrator(sequelize)
  await umzug.down({ to: 0 })
  await umzug.up()
  resetSigningKeyCache()
  writeFileSync(path.join(dir, 'orbit.epub'), Buffer.from('PK fake epub'))
  writeFileSync(path.join(dir, '01.mp3'), Buffer.alloc(100, 1))
  const lib = await Library.create({ name: 'Books', type: 'books', folders: [dir] })
  libraryId = lib.get('id') as string
  await addWork(sequelize, {
    title: 'Orbit Notes',
    contributors: [{ name: 'Ada Example', role: 'author' }],
    series: [{ name: 'Orbits', position: '2' }],
    editions: [
      { format: 'ebook', holdings: [{ kind: 'local', libraryId, files: [{ path: path.join(dir, 'orbit.epub') }] }] },
      { format: 'audiobook', holdings: [{ kind: 'local', libraryId, files: [{ path: path.join(dir, '01.mp3'), trackIndex: 1, durationSec: 60 }] }] },
      { format: 'physical', holdings: [{ kind: 'physical', room: 'Study', shelf: 'A1' }] }
    ]
  })
  await addWork(sequelize, { title: 'A Quiet Harbor', editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId, files: [{ path: path.join(dir, 'missing.pdf') }] }] }] })
  await User.create({ username: 'reader', passwordHash: await hashPassword('reading is fun'), role: 'user' })
})
afterAll(() => sequelize.close())

describe('library API for the apps', () => {
  it('signs in and refuses admin routes to normal users', async () => {
    expect((await request(app).post('/api/v2/login').send({ username: 'reader', password: 'wrong' })).status).toBe(401)
    const res = await request(app).post('/api/v2/login').send({ username: 'reader', password: 'reading is fun' })
    token = res.body.token
    expect(res.body.user).toMatchObject({ username: 'reader', role: 'user' })
    expect((await request(app).get('/api/v2/jobs').set('Authorization', `Bearer ${token}`)).status).toBe(403)
  })

  it('lists works with format chips, sorted, searchable and by library', async () => {
    const auth = { Authorization: `Bearer ${token}` }
    const all = await request(app).get(`/api/v2/works?libraryId=${libraryId}`).set(auth)
    expect(all.body.total).toBe(2)
    expect(all.body.works.map((w: { title: string }) => w.title)).toEqual(['Orbit Notes', 'A Quiet Harbor'])
    expect(all.body.works[0].formats.sort()).toEqual(['audiobook', 'ebook', 'physical'])
    // Some databases store creation time to the second, so make the order unambiguous.
    const older = (await Work.findOne({ where: { title: 'Orbit Notes' } }))!
    older.set('createdAt', new Date(Date.now() - 86_400_000), { raw: true })
    older.changed('createdAt', true)
    await older.save({ silent: true })
    const recent = await request(app).get('/api/v2/works?sort=added').set(auth)
    expect(recent.body.works.map((w: { title: string }) => w.title)).toEqual(['A Quiet Harbor', 'Orbit Notes'])
    const found = await request(app).get('/api/v2/works?q=harbor').set(auth)
    expect(found.body.works.map((w: { title: string }) => w.title)).toEqual(['A Quiet Harbor'])
  })

  it('returns a full work, streams its files and keeps progress', async () => {
    const auth = { Authorization: `Bearer ${token}` }
    const list = await request(app).get('/api/v2/works?q=orbit').set(auth)
    const work = (await request(app).get(`/api/v2/works/${list.body.works[0].id}`).set(auth)).body
    expect(work.series).toEqual([expect.objectContaining({ name: 'Orbits', position: '2' })])
    const ebook = work.editions.find((e: { format: string }) => e.format === 'ebook')
    const file = ebook.holdings[0].files[0]
    expect(file).toMatchObject({ format: 'epub', mime: 'application/epub+zip' })
    const physical = work.editions.find((e: { format: string }) => e.format === 'physical')
    expect(physical.holdings[0]).toMatchObject({ kind: 'physical', room: 'Study', shelf: 'A1' })

    const body = await request(app).get(`${file.url}?token=${token}`)
    expect(body.status).toBe(200)
    expect(body.headers['content-type']).toContain('application/epub+zip')

    expect((await request(app).post('/api/v2/progress').set(auth).send({ holdingId: ebook.holdings[0].id, fraction: 'x' })).status).toBe(400)
    expect((await request(app).post('/api/v2/progress').set(auth).send({ holdingId: ebook.holdings[0].id, fraction: 0.3, locator: 'epubcfi(/6/2)' })).status).toBe(201)
    const again = (await request(app).get(`/api/v2/works/${work.id}`).set(auth)).body
    expect(again.progress[ebook.holdings[0].id]).toMatchObject({ fraction: 0.3, locator: 'epubcfi(/6/2)' })
    const cont = await request(app).get('/api/v2/continue').set(auth)
    expect(cont.body.works.map((w: { title: string }) => w.title)).toEqual(['Orbit Notes'])
  })

  it('keeps every book in Continue after a long sitting with one of them', async () => {
    const auth = { Authorization: `Bearer ${token}` }
    const userId = (await User.findOne({ where: { username: 'reader' } }))!.get('id') as string
    const harbor = (await request(app).get('/api/v2/works?q=harbor').set(auth)).body.works[0]
    const copy = (await request(app).get(`/api/v2/works/${harbor.id}`).set(auth)).body.editions[0].holdings[0].id
    // Half an hour of listening saves a place every few seconds: far more rows than books.
    const start = Date.now() + 1000
    await ProgressEvent.bulkCreate(Array.from({ length: 400 }, (_, i) => ({ userId, holdingId: copy, fraction: 0.1 + i / 1000, at: new Date(start + i * 10) })))
    const cont = await request(app).get('/api/v2/continue').set(auth)
    expect(cont.body.works.map((w: { title: string }) => w.title)).toEqual(['A Quiet Harbor', 'Orbit Notes'])
    // The list shows the newest place, not an older one.
    expect((await request(app).get(`/api/v2/works/${harbor.id}`).set(auth)).body.progress[copy].fraction).toBeCloseTo(0.499)
    expect(await latestEvents(userId)).toHaveLength(2)
    expect(await latestEvents(userId, { since: new Date(start - 1000) })).toHaveLength(1)
    expect(await latestEvents(userId, { holdingIds: [] })).toHaveLength(0)
  })

  it('answers 404 for unknown ids and needs a token', async () => {
    expect((await request(app).get('/api/v2/works/not-an-id').set('Authorization', `Bearer ${token}`)).status).toBe(404)
    expect((await request(app).get('/api/v2/works')).status).toBe(401)
  })
})
