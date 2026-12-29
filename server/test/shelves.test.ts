import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { hashPassword, issueToken, resetSigningKeyCache } from '../src/auth/index.js'
import { createSequelize } from '../src/db/index.js'
import { migrator } from '../src/db/migrate.js'
import { addWork } from '../src/library/catalog.js'
import { recordProgress } from '../src/library/progress.js'
import { Contributor, Edition, Holding, initModels, Library, Series, User, Work } from '../src/model/index.js'

const sequelize = createSequelize()
initModels(sequelize)
const app = createApp(sequelize)
let me = ''
let other = ''
let userId = ''
const ids: Record<string, string> = {}

async function holdingOf(title: string, format: string) {
  const h = await Holding.findOne({ include: [{ model: Edition, as: 'edition', where: { workId: ids[title], format } }] })
  return h!.get('id') as string
}

beforeAll(async () => {
  const umzug = migrator(sequelize)
  await umzug.down({ to: 0 })
  await umzug.up()
  resetSigningKeyCache()
  const lib = await Library.create({ name: 'Books', type: 'books', folders: ['/books'] })
  const libraryId = lib.get('id') as string
  const book = async (title: string, format: 'ebook' | 'audiobook', extra: object = {}) => {
    const w = await addWork(sequelize, { title, ...extra, editions: [{ format, holdings: [{ kind: 'local', libraryId, files: [{ path: `/books/${title}.${format === 'ebook' ? 'epub' : 'mp3'}` }] }] }] })
    ids[title] = (w as Work).get('id') as string
  }
  await book('Orbit Notes', 'ebook', { contributors: [{ name: 'Ada Example', role: 'author' }], series: [{ name: 'Orbits', position: '1' }] })
  await book('Orbit Returns', 'ebook', { contributors: [{ name: 'Ada Example', role: 'author' }], series: [{ name: 'Orbits', position: '2' }] })
  await book('Harbor Signal', 'audiobook', { contributors: [{ name: 'Sam Reader', role: 'author' }] })
  await book('Quiet Fields', 'ebook')
  // One book added long ago.
  await Work.update({ createdAt: new Date('2020-01-01') }, { where: { id: ids['Quiet Fields'] } })

  const u = await User.create({ username: 'reader', passwordHash: await hashPassword('reading is fun'), role: 'user' })
  userId = u.get('id') as string
  me = await issueToken(userId)
  const o = await User.create({ username: 'other', passwordHash: await hashPassword('reading is fun'), role: 'user' })
  other = await issueToken(o.get('id') as string)

  // Reading Orbit Notes, finished Harbor Signal (after an earlier unfinished position).
  await recordProgress({ userId, holdingId: await holdingOf('Orbit Notes', 'ebook'), fraction: 0.4 })
  await recordProgress({ userId, holdingId: await holdingOf('Harbor Signal', 'audiobook'), fraction: 0.5, at: new Date(Date.now() - 60_000) })
  await recordProgress({ userId, holdingId: await holdingOf('Harbor Signal', 'audiobook'), fraction: 1, finished: true })
})
afterAll(() => sequelize.close())

const titles = (body: { works: { title: string }[] }) => body.works.map((w) => w.title).sort()
const get = (url: string, token = me) => request(app).get(url).set('Authorization', `Bearer ${token}`)

describe('library filters', () => {
  it('filters by format, reading state, author, series and age', async () => {
    expect(titles((await get('/api/v2/works?format=audiobook')).body)).toEqual(['Harbor Signal'])
    expect(titles((await get('/api/v2/works?status=finished')).body)).toEqual(['Harbor Signal'])
    expect(titles((await get('/api/v2/works?status=reading')).body)).toEqual(['Orbit Notes'])
    expect(titles((await get('/api/v2/works?status=unread')).body)).toEqual(['Orbit Returns', 'Quiet Fields'])
    // Someone else's progress doesn't count.
    expect((await get('/api/v2/works?status=unread', other)).body.total).toBe(4)
    const ada = (await Contributor.findOne({ where: { name: 'Ada Example' } }))!.get('id')
    expect(titles((await get(`/api/v2/works?authorId=${ada}&format=ebook`)).body)).toEqual(['Orbit Notes', 'Orbit Returns'])
    const orbits = (await Series.findOne({ where: { name: 'Orbits' } }))!.get('id')
    expect(titles((await get(`/api/v2/works?seriesId=${orbits}&status=unread`)).body)).toEqual(['Orbit Returns'])
    expect((await get('/api/v2/works?addedWithinDays=30')).body.total).toBe(3)
  })

  it('explains a filter it does not understand', async () => {
    const res = await get('/api/v2/works?status=someday')
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/status must be one of/)
  })
})

describe('shelves', () => {
  let manual = ''
  let smart = ''

  it('makes a manual shelf and puts books on it', async () => {
    const res = await request(app)
      .post('/api/v2/shelves')
      .set('Authorization', `Bearer ${me}`)
      .send({ name: ' Holiday reads ', workIds: [ids['Quiet Fields']] })
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({ name: 'Holiday reads', kind: 'manual', books: 1, rules: null })
    manual = res.body.id
    expect((await request(app).put(`/api/v2/shelves/${manual}/works/${ids['Orbit Notes']}`).set('Authorization', `Bearer ${me}`)).status).toBe(201)
    // Adding twice is harmless.
    expect((await request(app).put(`/api/v2/shelves/${manual}/works/${ids['Orbit Notes']}`).set('Authorization', `Bearer ${me}`)).status).toBe(200)
    const shelf = (await get(`/api/v2/shelves/${manual}`)).body
    expect(shelf.total).toBe(2)
    // Most recently shelved first.
    expect(shelf.works.map((w: { title: string }) => w.title)).toEqual(['Orbit Notes', 'Quiet Fields'])
    // The shelves list carries the first books, for their covers.
    const listed = (await get('/api/v2/shelves')).body.shelves.find((s: { id: string }) => s.id === manual)
    expect(listed.covers).toEqual([ids['Orbit Notes'], ids['Quiet Fields']])
  })

  it('makes a smart shelf that follows its rules', async () => {
    const res = await request(app)
      .post('/api/v2/shelves')
      .set('Authorization', `Bearer ${me}`)
      .send({ name: 'Unread ebooks', kind: 'smart', rules: { format: 'ebook', status: 'unread', sort: 'title' } })
    expect(res.status).toBe(201)
    smart = res.body.id
    expect(res.body).toMatchObject({ kind: 'smart', rules: { format: 'ebook', status: 'unread', sort: 'title' } })
    expect((await get(`/api/v2/shelves/${smart}`)).body.works.map((w: { title: string }) => w.title)).toEqual(['Orbit Returns', 'Quiet Fields'])
    // Starting a book takes it off.
    await recordProgress({ userId, holdingId: await holdingOf('Quiet Fields', 'ebook'), fraction: 0.1 })
    expect(titles((await get(`/api/v2/shelves/${smart}`)).body)).toEqual(['Orbit Returns'])
    const patched = await request(app).patch(`/api/v2/shelves/${smart}`).set('Authorization', `Bearer ${me}`).send({ name: 'Ebooks', rules: { format: 'ebook' } })
    expect(patched.body).toMatchObject({ name: 'Ebooks', books: 3 })
    expect((await request(app).put(`/api/v2/shelves/${smart}/works/${ids['Orbit Notes']}`).set('Authorization', `Bearer ${me}`)).status).toBe(400)
    expect((await request(app).post('/api/v2/shelves').set('Authorization', `Bearer ${me}`).send({ name: 'x', kind: 'smart', rules: { format: 'scroll' } })).status).toBe(400)
  })

  it('lists shelves with counts, and which ones hold a book', async () => {
    const list = (await get(`/api/v2/shelves?workId=${ids['Orbit Notes']}`)).body.shelves
    expect(list).toEqual([
      expect.objectContaining({ name: 'Ebooks', kind: 'smart', books: 3 }),
      expect.objectContaining({ name: 'Holiday reads', kind: 'manual', books: 2, contains: true })
    ])
    expect(list[0].contains).toBeUndefined()
  })

  it("keeps each person's shelves to themselves", async () => {
    expect((await get('/api/v2/shelves', other)).body.shelves).toEqual([])
    expect((await get(`/api/v2/shelves/${manual}`, other)).status).toBe(404)
    expect((await request(app).delete(`/api/v2/shelves/${manual}`).set('Authorization', `Bearer ${other}`)).status).toBe(404)
  })

  it('keeps shelves inside shelves', async () => {
    const auth = { Authorization: `Bearer ${me}` }
    const make = async (name: string, parentId?: string) => request(app).post('/api/v2/shelves').set(auth).send({ name, kind: 'manual', parentId })
    const top = (await make('Places')).body
    expect(top.parentId).toBeNull()
    const mid = (await make('Coasts', top.id)).body
    const low = (await make('Harbours', mid.id)).body
    expect(mid.parentId).toBe(top.id)
    const move = (id: string, parentId: string | null) => request(app).patch(`/api/v2/shelves/${id}`).set(auth).send({ parentId })
    // Not inside itself, nor inside one of its own.
    expect((await move(top.id, top.id)).status).toBe(400)
    expect((await move(top.id, low.id)).status).toBe(400)
    // Nor inside someone else's.
    const theirs = (await request(app).post('/api/v2/shelves').set('Authorization', `Bearer ${other}`).send({ name: 'Theirs', kind: 'manual' })).body
    expect((await move(low.id, theirs.id)).status).toBe(400)
    expect((await make('Lost', theirs.id)).status).toBe(400)
    // Removing the one between moves what it held up to where it was.
    await request(app).delete(`/api/v2/shelves/${mid.id}`).set(auth).expect(204)
    expect((await get('/api/v2/shelves')).body.shelves.find((s: { id: string }) => s.id === low.id).parentId).toBe(top.id)
    expect((await move(low.id, null)).body.parentId).toBeNull()
    for (const id of [top.id, low.id]) await request(app).delete(`/api/v2/shelves/${id}`).set(auth).expect(204)
    await request(app).delete(`/api/v2/shelves/${theirs.id}`).set('Authorization', `Bearer ${other}`).expect(204)
  })

  it('takes books off, and drops removed books', async () => {
    expect((await request(app).delete(`/api/v2/shelves/${manual}/works/${ids['Orbit Notes']}`).set('Authorization', `Bearer ${me}`)).status).toBe(204)
    await Work.destroy({ where: { id: ids['Quiet Fields'] } })
    expect((await get(`/api/v2/shelves/${manual}`)).body.total).toBe(0)
    expect((await request(app).delete(`/api/v2/shelves/${manual}`).set('Authorization', `Bearer ${me}`)).status).toBe(204)
    expect((await get('/api/v2/shelves')).body.shelves.map((s: { name: string }) => s.name)).toEqual(['Ebooks'])
  })
})

describe('a shelf in order', () => {
  const as = (token: string) => ({ Authorization: `Bearer ${token}` })
  // Tests above take books away, so these have their own.
  const shelved = async (title: string) => {
    const libraryId = (await Library.findOne())!.get('id') as string
    ids[title] = (await addWork(sequelize, { title, editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId, files: [{ path: `/books/${title}.epub` }] }] }] })).get('id') as string
  }
  it('keeps the order it is given, puts later books last, and goes back to newest first', async () => {
    for (const title of ['One', 'Two', 'Three', 'Four']) await shelved(title)
    const made = await request(app).post('/api/v2/shelves').set(as(me)).send({ name: 'Set' })
    const at = `/api/v2/shelves/${made.body.id}`
    for (const title of ['One', 'Two', 'Three']) await request(app).put(`${at}/works/${ids[title]}`).set(as(me)).expect(201)
    const titles = async () => (await request(app).get(at).set(as(me))).body.works.map((w: { title: string }) => w.title)
    const order = (workIds: unknown, token = me) => request(app).put(`${at}/order`).set(as(token)).send({ workIds })
    expect((await order([ids['Two'], ids['Three'], ids['One']])).status).toBe(204)
    expect(await titles()).toEqual(['Two', 'Three', 'One'])
    await request(app).put(`${at}/works/${ids['Four']}`).set(as(me)).expect(201)
    expect(await titles()).toEqual(['Two', 'Three', 'One', 'Four'])
    expect((await order('x')).status).toBe(400)
    expect((await order([], other)).status).toBe(404)
    await order([])
    expect((await titles())[0]).toBe('Four')
    const smart = await request(app).post('/api/v2/shelves').set(as(me)).send({ name: 'Smart', kind: 'smart', rules: {} })
    expect((await request(app).put(`/api/v2/shelves/${smart.body.id}/order`).set(as(me)).send({ workIds: [] })).status).toBe(400)
  })

  it('gives the PDFs of a shelf as a setlist', async () => {
    const libraryId = (await Library.findOne())!.get('id') as string
    const piece = async (title: string, files: string[]) => (await addWork(sequelize, { title, editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId, files: files.map((f) => ({ path: `/books/${title}.${f}` })) }] }] })).get('id') as string
    const [waltz, both, rag] = [await piece('Waltz', ['pdf']), await piece('Both', ['pdf', 'epub']), await piece('Rag', ['PDF'])]
    const made = await request(app).post('/api/v2/shelves').set(as(me)).send({ name: 'Gig', workIds: [waltz, both, rag, ids['One']] })
    await request(app).put(`/api/v2/shelves/${made.body.id}/order`).set(as(me)).send({ workIds: [rag, both, waltz] })
    const list = (await request(app).get(`/api/v2/shelves/${made.body.id}/setlist`).set(as(me))).body
    expect(list.name).toBe('Gig')
    expect(list.pieces.map((p: { title: string }) => p.title)).toEqual(['Rag', 'Waltz'])
    expect(list.pieces[0]).toMatchObject({ workId: rag, holdingId: expect.any(String) })
    expect((await request(app).get(`/api/v2/shelves/${made.body.id}/setlist`).set(as(other))).status).toBe(404)
  })
})
