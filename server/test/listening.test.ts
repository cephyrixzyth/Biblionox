import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { cleanSettings } from '../src/library/listening.js'
import { Edition, Holding, Library, UserLibraryGrant, Work } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Awaited<ReturnType<typeof freshDatabase>>
let app: ReturnType<typeof createApp>
let auth: Record<string, string>
let otherAuth: Record<string, string>
const ids: Record<string, string> = {}
const holdings: Record<string, string> = {}

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize)
  const lib = await Library.create({ name: 'Books', type: 'books', folders: ['/books'] })
  const libraryId = lib.get('id') as string
  const grown = (await Library.create({ name: 'Grown-ups', type: 'books', folders: ['/grown'] })).get('id') as string
  const add = async (title: string, format: 'ebook' | 'audiobook', inLibrary = libraryId) => {
    const file = format === 'audiobook' ? { path: `/books/${title}.m4b`, mime: 'audio/mp4', durationSec: 600 } : { path: `/books/${title}.epub`, mime: 'application/epub+zip' }
    const w = (await addWork(sequelize, { title, editions: [{ format, holdings: [{ kind: 'local', libraryId: inLibrary, files: [file] }] }] })) as Work
    ids[title] = w.get('id') as string
    const h = await Holding.findOne({ include: [{ model: Edition, as: 'edition', where: { workId: ids[title] } }] })
    holdings[title] = h!.get('id') as string
  }
  for (const t of ['Alpha', 'Bravo', 'Charlie', 'Delta']) await add(t, 'audiobook')
  await add('Paper Only', 'ebook')
  await add('Late Night', 'audiobook', grown)
  auth = (await userWithToken('listener', 'user')).auth
  otherAuth = (await userWithToken('someone', 'user')).auth
})
afterAll(() => sequelize.close())

const titles = (body: { items: { work: { title: string } }[] }) => body.items.map((i) => i.work.title)

describe('Up Next', () => {
  it('adds at the end or next, moves repeats, and refuses books with nothing to play', async () => {
    await request(app).post('/api/v2/queue').set(auth).send({ workId: ids.Alpha }).expect(201)
    await request(app).post('/api/v2/queue').set(auth).send({ workId: ids.Bravo }).expect(201)
    const res = await request(app).post('/api/v2/queue').set(auth).send({ workId: ids.Charlie, next: true }).expect(201)
    expect(titles(res.body)).toEqual(['Charlie', 'Alpha', 'Bravo'])
    expect(res.body.items[0].holdingId).toBe(holdings.Charlie)
    // Adding a book that's already there moves it.
    expect(titles((await request(app).post('/api/v2/queue').set(auth).send({ workId: ids.Charlie })).body)).toEqual(['Alpha', 'Bravo', 'Charlie'])
    const paper = await request(app).post('/api/v2/queue').set(auth).send({ workId: ids['Paper Only'] })
    expect(paper.status).toBe(400)
    expect(paper.body.error).toMatch(/no audiobook/)
  })

  it('is private to each person', async () => {
    expect((await request(app).get('/api/v2/queue').set(otherAuth)).body.items).toEqual([])
  })

  it('reorders by item id and removes by item or book id', async () => {
    const { body } = await request(app).get('/api/v2/queue').set(auth)
    const [a, b, c] = body.items.map((i: { id: string }) => i.id)
    expect(titles((await request(app).put('/api/v2/queue').set(auth).send({ ids: [c, a, b] })).body)).toEqual(['Charlie', 'Alpha', 'Bravo'])
    await request(app).delete(`/api/v2/queue/${a}`).set(auth).expect(204)
    await request(app).delete(`/api/v2/queue/${ids.Bravo}`).set(auth).expect(204)
    expect(titles((await request(app).get('/api/v2/queue').set(auth)).body)).toEqual(['Charlie'])
  })

  it('advances: drops the finished book and hands back the next one', async () => {
    await request(app).put('/api/v2/queue').set(auth).send({ workIds: [ids.Alpha, ids.Bravo, ids['Paper Only'], ids.Charlie] }).expect(200)
    expect(titles((await request(app).get('/api/v2/queue').set(auth)).body)).toEqual(['Alpha', 'Bravo', 'Charlie'])
    // Finished Bravo early: it leaves the list, and Alpha comes next.
    const res = await request(app).post('/api/v2/queue/advance').set(auth).send({ finishedWorkId: ids.Bravo }).expect(200)
    expect(res.body.next).toEqual({ workId: ids.Alpha, holdingId: holdings.Alpha })
    expect(titles((await request(app).get('/api/v2/queue').set(auth)).body)).toEqual(['Charlie'])
    await request(app).post('/api/v2/queue/advance').set(auth).send({}).expect(200)
    expect((await request(app).post('/api/v2/queue/advance').set(auth).send({})).body.next).toBeNull()
  })

  it('clears', async () => {
    await request(app).post('/api/v2/queue').set(auth).send({ workId: ids.Delta }).expect(201)
    await request(app).delete('/api/v2/queue').set(auth).expect(204)
    expect((await request(app).get('/api/v2/queue').set(auth)).body.items).toEqual([])
  })
})

describe('playlists', () => {
  let id = ''
  it('creates with books, lists with counts and whether a book is on each', async () => {
    const res = await request(app).post('/api/v2/playlists').set(auth).send({ name: ' Road trip ', workIds: [ids.Bravo, ids.Alpha] }).expect(201)
    id = res.body.id
    expect(res.body.name).toBe('Road trip')
    expect(res.body.works.map((w: { title: string }) => w.title)).toEqual(['Bravo', 'Alpha'])
    const list = await request(app).get(`/api/v2/playlists?workId=${ids.Alpha}`).set(auth)
    expect(list.body.playlists).toEqual([{ id, name: 'Road trip', description: null, books: 2, contains: true }])
    expect((await request(app).get('/api/v2/playlists').set(otherAuth)).body.playlists).toEqual([])
    await request(app).get(`/api/v2/playlists/${id}`).set(otherAuth).expect(404)
  })

  it('only takes audiobooks', async () => {
    const res = await request(app).put(`/api/v2/playlists/${id}/works/${ids['Paper Only']}`).set(auth)
    expect(res.status).toBe(400)
    await request(app).post('/api/v2/playlists').set(auth).send({ name: 'Mixed', workIds: [ids['Paper Only']] }).expect(400)
    expect((await request(app).get('/api/v2/playlists').set(auth)).body.playlists).toHaveLength(1)
  })

  it('adds, reorders, removes and renames', async () => {
    await request(app).put(`/api/v2/playlists/${id}/works/${ids.Charlie}`).set(auth).expect(201)
    await request(app).put(`/api/v2/playlists/${id}/works/${ids.Charlie}`).set(auth).expect(200)
    const res = await request(app).patch(`/api/v2/playlists/${id}`).set(auth).send({ name: 'Drive', workIds: [ids.Charlie, ids.Alpha, ids.Bravo] }).expect(200)
    expect(res.body.name).toBe('Drive')
    expect(res.body.works.map((w: { title: string }) => w.title)).toEqual(['Charlie', 'Alpha', 'Bravo'])
    await request(app).delete(`/api/v2/playlists/${id}/works/${ids.Alpha}`).set(auth).expect(204)
    expect((await request(app).get(`/api/v2/playlists/${id}`).set(auth)).body.works.map((w: { title: string }) => w.title)).toEqual(['Charlie', 'Bravo'])
  })

  it('plays: the first book starts and the rest become Up Next', async () => {
    await request(app).post('/api/v2/queue').set(auth).send({ workId: ids.Delta }).expect(201)
    const res = await request(app).post(`/api/v2/playlists/${id}/play`).set(auth).expect(200)
    expect(res.body.next.workId).toBe(ids.Charlie)
    expect(titles((await request(app).get('/api/v2/queue').set(auth)).body)).toEqual(['Bravo'])
  })

  it('deletes', async () => {
    await request(app).delete(`/api/v2/playlists/${id}`).set(auth).expect(204)
    expect((await request(app).get('/api/v2/playlists').set(auth)).body.playlists).toEqual([])
  })
})

describe('player settings', () => {
  it('checks values', () => {
    expect(cleanSettings({ speed: 1.25, skipSilence: true }, true)).toEqual({ set: { speed: 1.25, skipSilence: true }, remove: [] })
    expect(() => cleanSettings({ speed: 9 }, false)).toThrow(/speed/)
    expect(() => cleanSettings({ smartRewind: 'yes' }, false)).toThrow(/true or false/)
    expect(() => cleanSettings({ smartRewind: true }, true)).toThrow(/one book/)
    expect(() => cleanSettings({ colour: 1 }, false)).toThrow(/Unknown/)
  })

  it('keeps defaults and per-book overrides, and a book can go back to the defaults', async () => {
    const fresh = await request(app).get(`/api/v2/listening/settings?workId=${ids.Alpha}`).set(auth).expect(200)
    expect(fresh.body.effective).toMatchObject({ speed: 1, smartRewind: true, autoAdvance: true, volumeBoost: 1 })
    await request(app).patch('/api/v2/listening/settings').set(auth).send({ speed: 1.5, smartRewind: false }).expect(200)
    const book = await request(app).patch(`/api/v2/listening/settings/${ids.Alpha}`).set(auth).send({ speed: 2, volumeBoost: 2 }).expect(200)
    expect(book.body.book).toEqual({ speed: 2, volumeBoost: 2 })
    expect(book.body.effective).toMatchObject({ speed: 2, volumeBoost: 2, smartRewind: false })
    // Another book uses the defaults.
    expect((await request(app).get(`/api/v2/listening/settings?workId=${ids.Bravo}`).set(auth)).body.effective.speed).toBe(1.5)
    const back = await request(app).patch(`/api/v2/listening/settings/${ids.Alpha}`).set(auth).send({ speed: null }).expect(200)
    expect(back.body.effective).toMatchObject({ speed: 1.5, volumeBoost: 2 })
    await request(app).patch(`/api/v2/listening/settings/${ids.Alpha}`).set(auth).send({ smartRewind: true }).expect(400)
    // Someone else's settings are their own.
    expect((await request(app).get('/api/v2/listening/settings').set(otherAuth)).body.effective.speed).toBe(1)
  })
})

describe('per-person access', () => {
  it('keeps books from libraries a person cannot use out of Up Next, playlists and the audio tools', async () => {
    const limited = await userWithToken('limited', 'user')
    await limited.user.update({ allLibraries: false })
    await UserLibraryGrant.create({ userId: limited.id, libraryId: (await Library.findOne({ where: { name: 'Books' } }))!.get('id') })
    const as = limited.auth
    await request(app).post('/api/v2/queue').set(as).send({ workId: ids['Late Night'] }).expect(404)
    await request(app).put('/api/v2/queue').set(as).send({ workIds: [ids['Late Night'], ids.Alpha] }).expect(200)
    expect(titles((await request(app).get('/api/v2/queue').set(as)).body)).toEqual(['Alpha'])
    const list = await request(app).post('/api/v2/playlists').set(as).send({ name: 'Mine', workIds: [ids['Late Night'], ids.Bravo] }).expect(201)
    expect(list.body.works.map((w: { title: string }) => w.title)).toEqual(['Bravo'])
    await request(app).put(`/api/v2/playlists/${list.body.id}/works/${ids['Late Night']}`).set(as).send().expect(404)
    await request(app).get(`/api/v2/holdings/${holdings['Late Night']}/chapters`).set(as).expect(404)
    await request(app).get(`/api/v2/holdings/${holdings.Alpha}/chapters`).set(as).expect(200)
    await request(app).patch(`/api/v2/listening/settings/${ids['Late Night']}`).set(as).send({ speed: 2 }).expect(404)
  })
})
