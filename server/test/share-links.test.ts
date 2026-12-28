import { writeFileSync } from 'node:fs'
import path from 'node:path'
import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { Library, ShareLink, User, Work } from '../src/model/index.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let admin: Awaited<ReturnType<typeof userWithToken>>
let member: Awaited<ReturnType<typeof userWithToken>>
let guest: Awaited<ReturnType<typeof userWithToken>>
let salt: string
let fox: string

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize, {})
  admin = await userWithToken('keeper')
  member = await userWithToken('reader', 'user')
  guest = await userWithToken('visitor', 'guest')
  const file = path.join(tempDir('share'), 'Salt.epub')
  writeFileSync(file, 'the book')
  const library = await Library.create({ name: 'Books', type: 'books' })
  const add = async (title: string, ageRating?: number) => {
    const w = await addWork(sequelize, {
      title,
      description: '<p>A <b>voyage</b>.</p><p>And back.</p>',
      contributors: [{ name: 'Mira Vale', role: 'author' }],
      editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId: library.get('id') as string, files: title === 'Salt' ? [{ path: file, size: 8 }] : [] }] }]
    })
    if (ageRating) await Work.update({ ageRating }, { where: { id: w.get('id') } })
    return w.get('id') as string
  }
  salt = await add('Salt')
  fox = await add('Fox', 18)
})
afterAll(() => sequelize.close())

const settings = (body: object) => request(app).put('/api/v2/admin/share-links').set(admin.auth).send(body).expect(200)
const make = (body: object, who = member) => request(app).post('/api/v2/share-links').set(who.auth).send(body)
const tokenOf = (url: string) => /#\/shared\/([\w-]+)$/.exec(url)![1]
const look = (token: string, rest = '') => request(app).get(`/api/v2/shared/${token}${rest}`)

describe('share links', () => {
  it('are off until an admin allows them', async () => {
    expect((await request(app).get(`/api/v2/share-links?workId=${salt}`).set(member.auth).expect(200)).body).toEqual({ allowed: false, downloads: false, links: [] })
    await make({ workId: salt }).expect(403)
    await make({ workId: salt }, admin).expect(403)
    await request(app).put('/api/v2/admin/share-links').set(member.auth).send({ enabled: true }).expect(403)
    await settings({ enabled: true })
    await make({ workId: salt }).expect(201)
    await make({ workId: salt }, guest).expect(403)
    await request(app).post('/api/v2/share-links').send({ workId: salt }).expect(401)
  })

  it('show a book to anyone, without its files unless allowed', async () => {
    const token = tokenOf((await make({ workId: salt }).expect(201)).body.url)
    const res = await look(token).expect(200)
    expect(res.body).toEqual({ kind: 'book', id: salt, title: 'Salt', authors: ['Mira Vale'], description: 'A voyage.\nAnd back.', files: [] })
    expect(res.headers['x-robots-tag']).toContain('noindex')
    expect(res.headers['cache-control']).toContain('no-store')
    await look('nope').expect(404)
    // The key opens nothing else.
    await request(app).get(`/api/v2/works/${salt}`).set({ Authorization: `Bearer ${token}` }).expect(401)
    await look(token, `/covers/${fox}`).expect(404)

    await make({ workId: salt, downloads: true }).expect(403)
    await settings({ downloads: true })
    const open = tokenOf((await make({ workId: salt, downloads: true }).expect(201)).body.url)
    const { files } = (await look(open).expect(200)).body
    expect(files).toMatchObject([{ name: 'Salt.epub', format: 'ebook', size: 8 }])
    const got = await look(open, `/files/${files[0].id}`).buffer(true).parse((r, done) => { let s = ''; r.on('data', (c) => (s += c)); r.on('end', () => done(null, s)) }).expect(200)
    expect(got.body).toBe('the book')
    expect(got.headers['content-disposition']).toContain('attachment')
    expect(got.headers['content-type']).toContain('application/octet-stream')
    // The link made without files still has none, and an admin can take files back from all.
    await look(token, `/files/${files[0].id}`).expect(404)
    await settings({ downloads: false })
    await look(open, `/files/${files[0].id}`).expect(404)
    expect((await look(open).expect(200)).body.files).toEqual([])
  })

  it('show only what the person who made them may see, as it is now', async () => {
    const both = await request(app).post('/api/v2/shelves').set(member.auth).send({ name: 'Voyages', kind: 'manual' })
    const shelfId = both.body.id as string
    for (const workId of [salt, fox]) await request(app).put(`/api/v2/shelves/${shelfId}/works/${workId}`).set(member.auth).send({}).expect((r) => expect(r.status).toBeLessThan(300))
    await make({ shelfId }, admin).expect(404)
    await make({ shelfId, downloads: true }).expect(400)
    const shelf = tokenOf((await make({ shelfId }).expect(201)).body.url)
    const book = tokenOf((await make({ workId: fox }).expect(201)).body.url)
    expect((await look(shelf).expect(200)).body).toMatchObject({ kind: 'shelf', name: 'Voyages', total: 2 })
    await look(book).expect(200)

    await User.update({ maxAgeRating: 12 }, { where: { id: member.id } })
    const now = (await look(shelf).expect(200)).body
    expect([now.total, now.books.map((b: { title: string }) => b.title)]).toEqual([1, ['Salt']])
    await look(book).expect(404)
    await make({ workId: fox }).expect(404)
    await User.update({ maxAgeRating: null, role: 'guest' }, { where: { id: member.id } })
    await look(shelf).expect(404)
    await User.update({ role: 'user', disabled: true }, { where: { id: member.id } })
    await look(shelf).expect(404)
    await User.update({ disabled: false }, { where: { id: member.id } })
    await look(shelf).expect(200)
    await request(app).delete(`/api/v2/shelves/${shelfId}`).set(member.auth)
    await look(shelf).expect(404)
  })

  it('end on their day, when stopped, and all at once', async () => {
    await make({ workId: salt, days: 0 }).expect(400)
    await make({ workId: salt, days: 1.5 }).expect(400)
    await make({}).expect(400)
    const made = (await make({ workId: salt, days: 7 }).expect(201)).body
    await look(tokenOf(made.url)).expect(200)
    await ShareLink.update({ expiresAt: new Date(Date.now() - 1000) }, { where: { id: made.id } })
    await look(tokenOf(made.url)).expect(404)
    const mine = await request(app).get(`/api/v2/share-links?workId=${salt}`).set(member.auth).expect(200)
    expect(mine.body.links.some((l: { id: string }) => l.id === made.id)).toBe(false)

    const other = (await make({ workId: salt }, admin).expect(201)).body
    // Someone else's link stays; an admin can stop anyone's.
    await request(app).delete(`/api/v2/share-links/${other.id}`).set(member.auth).expect(204)
    await look(tokenOf(other.url)).expect(200)
    const kept = (await make({ workId: salt }).expect(201)).body
    const all = (await request(app).get('/api/v2/admin/share-links').set(admin.auth).expect(200)).body.links
    expect(all.find((l: { id: string }) => l.id === kept.id)).toMatchObject({ title: 'Salt', username: 'reader' })
    expect(JSON.stringify(all)).not.toContain(tokenOf(kept.url))
    await request(app).delete(`/api/v2/share-links/${kept.id}`).set(admin.auth).expect(204)
    await look(tokenOf(kept.url)).expect(404)

    await settings({ enabled: false })
    await look(tokenOf(other.url)).expect(404)
  })
})
