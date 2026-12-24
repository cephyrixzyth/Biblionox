import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Sequelize } from 'sequelize'
import { createApp } from '../src/app.js'
import { JobQueue } from '../src/jobs/queue.js'
import { defineLibraryJobs } from '../src/library/scan.js'
import { File, StoreAccount, User, Work } from '../src/model/index.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
const queue = new JobQueue({ pollMs: 20 })

const touch = (p: string, body = 'x') => {
  mkdirSync(path.dirname(p), { recursive: true })
  writeFileSync(p, body)
}

beforeAll(async () => {
  sequelize = await freshDatabase()
  defineLibraryJobs(queue, sequelize)
  app = createApp(sequelize, { queue })
})
afterAll(() => sequelize.close())

describe('first run', () => {
  it('asks for setup until the first admin exists, then closes it', async () => {
    expect((await request(app).get('/api/v2/setup')).body).toEqual({ needed: true })
    const made = await request(app).post('/api/v2/setup').send({ username: 'owner', password: 'long enough' })
    expect(made.status).toBe(201)
    expect((await request(app).get('/api/v2/setup')).body).toEqual({ needed: false })
    expect((await request(app).post('/api/v2/setup').send({ username: 'second', password: 'long enough' })).status).toBe(409)
    const login = await request(app).post('/api/v2/login').send({ username: 'owner', password: 'long enough' })
    expect(login.body.user.role).toBe('admin')
  })
})

describe('admin', () => {
  let admin: Awaited<ReturnType<typeof userWithToken>>
  let member: Awaited<ReturnType<typeof userWithToken>>
  beforeAll(async () => {
    admin = await userWithToken('admin-a')
    member = await userWithToken('member-a', 'user')
  })

  it('keeps every admin route from members', async () => {
    for (const p of ['/api/v2/admin/libraries', '/api/v2/admin/users', '/api/v2/admin/settings', '/api/v2/admin/folders']) {
      expect((await request(app).get(p).set(member.auth)).status, p).toBe(403)
    }
  })

  it('adds a library and finds the books already in its folder, in place', async () => {
    const root = tempDir('lib')
    touch(path.join(root, 'Mira Vale', 'Salt Roads.epub'))
    touch(path.join(root, 'Ivo Hale', 'The Long Night', '01.mp3'))
    touch(path.join(root, 'Ivo Hale', 'The Long Night', '02.mp3'))
    touch(path.join(root, 'notes.txt.bak'))
    const made = await request(app).post('/api/v2/admin/libraries').set(admin.auth).send({ name: 'Home', type: 'books', folders: [root] })
    expect(made.status).toBe(201)
    expect(made.body.scanJobId).toBeTruthy()
    await queue.drain()
    const works = await Work.findAll({ order: [['title', 'ASC']] })
    expect(works.map((w) => w.get('title'))).toEqual(['Salt Roads', 'The Long Night'])
    // Files stay where they were.
    expect(await File.count({ where: { path: path.join(root, 'Mira Vale', 'Salt Roads.epub') } })).toBe(1)

    // A second scan only adds what is new.
    touch(path.join(root, 'Mira Vale', 'Second Tide.epub'))
    const first = await request(app).post(`/api/v2/admin/libraries/${made.body.id}/scan`).set(admin.auth).expect(202)
    // Pressing Scan again while that one waits gets the same scan, not a second one.
    const again = await request(app).post(`/api/v2/admin/libraries/${made.body.id}/scan`).set(admin.auth).expect(202)
    expect(again.body).toMatchObject({ jobId: first.body.jobId, already: true })
    await queue.drain()
    expect(await Work.count()).toBe(3)

    const list = await request(app).get('/api/v2/works?limit=10').set(admin.auth)
    expect(list.body.total).toBe(3)
    const authors = await request(app).get('/api/v2/authors').set(admin.auth)
    expect(authors.body.authors.map((a: { name: string; books: number }) => [a.name, a.books])).toEqual([
      ['Ivo Hale', 1],
      ['Mira Vale', 2]
    ])
    expect(authors.body.authors[1].covers).toHaveLength(2)
    const mira = await request(app).get(`/api/v2/authors/${authors.body.authors[1].id}`).set(admin.auth)
    expect(mira.body.works.map((w: { title: string }) => w.title)).toEqual(['Salt Roads', 'Second Tide'])

    // Removing the library forgets its books but leaves the files alone.
    await request(app).delete(`/api/v2/admin/libraries/${made.body.id}`).set(admin.auth).expect(204)
    expect(await Work.count()).toBe(0)
    expect((await request(app).get('/api/v2/admin/libraries').set(admin.auth)).body.libraries).toEqual([])
  })

  it('refuses relative folders and unknown types', async () => {
    expect((await request(app).post('/api/v2/admin/libraries').set(admin.auth).send({ name: 'X', type: 'books', folders: ['books'] })).body.error).toMatch(/full path/)
    expect((await request(app).post('/api/v2/admin/libraries').set(admin.auth).send({ name: 'X', type: 'scrolls', folders: [] })).body.error).toMatch(/Choose a type/)
  })

  it('manages accounts and keeps one admin', async () => {
    const made = await request(app).post('/api/v2/admin/users').set(admin.auth).send({ username: 'reader-b', password: 'turn the page', role: 'user' })
    expect(made.status).toBe(201)
    expect((await request(app).post('/api/v2/login').send({ username: 'reader-b', password: 'turn the page' })).status).toBe(200)
    await request(app).patch(`/api/v2/admin/users/${made.body.id}`).set(admin.auth).send({ password: 'a new password' }).expect(200)
    expect((await request(app).post('/api/v2/login').send({ username: 'reader-b', password: 'a new password' })).status).toBe(200)
    expect((await request(app).post('/api/v2/admin/users').set(admin.auth).send({ username: 'reader-b', password: 'another one' })).body.error).toMatch(/taken/)
    expect((await request(app).delete(`/api/v2/admin/users/${admin.id}`).set(admin.auth)).body.error).toMatch(/own account/)
    // A store account they linked goes with them (it has no database link to the account).
    await StoreAccount.create({ userId: made.body.id, pluginId: 'test-store', store: 'test', name: 'Their store', status: 'linked' })
    await request(app).delete(`/api/v2/admin/users/${made.body.id}`).set(admin.auth).expect(204)
    expect(await User.findOne({ where: { username: 'reader-b' } })).toBeNull()
    expect(await StoreAccount.count({ where: { userId: made.body.id } })).toBe(0)
  })

  it('leaves no account behind when its limits are refused', async () => {
    const account = { username: 'half-made', password: 'long enough', role: 'user' }
    expect((await request(app).post('/api/v2/admin/users').set(admin.auth).send({ ...account, access: { maxAgeRating: 99 } })).status).toBe(400)
    expect(await User.count({ where: { username: 'half-made' } })).toBe(0)
    expect((await request(app).post('/api/v2/admin/users').set(admin.auth).send({ ...account, access: { maxAgeRating: 12 } })).status).toBe(201)
  })

  it('stores the inbox folder and lists folders to choose from', async () => {
    const dir = tempDir('inbox')
    mkdirSync(path.join(dir, 'incoming'))
    expect((await request(app).put('/api/v2/admin/settings').set(admin.auth).send({ inboxFolder: dir })).body.inboxFolder).toBe(dir)
    const listing = await request(app).get(`/api/v2/admin/folders?path=${encodeURIComponent(dir)}`).set(admin.auth)
    expect(listing.body.folders).toEqual([{ name: 'incoming', path: path.join(dir, 'incoming') }])
  })
})
