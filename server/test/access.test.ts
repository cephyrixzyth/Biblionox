import { writeFileSync } from 'node:fs'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { ageFromRating } from '../src/auth/access.js'
import { hashPassword } from '../src/auth/index.js'
import { addWork } from '../src/library/catalog.js'
import { recordProvider } from '../src/library/metadata.js'
import { BookText, BookTextFile, File, Library, Notification, User, Work } from '../src/model/index.js'
import { publish } from '../src/notify/index.js'
import { freshDatabase, tempDir } from './helpers.js'

const sequelize = await freshDatabase()
const app = createApp(sequelize)
const dir = tempDir('access')
const ids: Record<string, string> = {}
const tokens: Record<string, string> = {}
const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` })
const titles = (res: request.Response) => (res.body.works as { title: string }[]).map((w) => w.title).sort()

async function book(title: string, libraryId: string, file: string, ageRating: number | null) {
  writeFileSync(path.join(dir, file), Buffer.from('PK fake'))
  await addWork(sequelize, {
    title,
    contributors: [{ name: 'Shared Author', role: 'author' }],
    series: [{ name: 'Shared Series', position: String(Object.keys(ids).length + 1) }],
    editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId, files: [{ path: path.join(dir, file) }] }] }]
  })
  const work = (await Work.findOne({ where: { title } }))!
  await work.update({ ageRating })
  ids[title] = work.get('id') as string
}

beforeAll(async () => {
  const kids = (await Library.create({ name: 'Kids', type: 'books', folders: [dir] })).get('id') as string
  const grown = (await Library.create({ name: 'Grown-ups', type: 'books', folders: [dir] })).get('id') as string
  ids.kids = kids
  ids.grown = grown
  await book('Picture Book', kids, 'picture.epub', 3)
  await book('Unrated Tale', kids, 'tale.epub', null)
  await book('Night Thriller', grown, 'thriller.epub', 16)
  await recordProvider('work', ids['Night Thriller'], 'test', 'subjects', ['Horror', 'Suspense'])
  await recordProvider('work', ids['Unrated Tale'], 'test', 'genres', ['Fairy Tales'])

  await User.create({ username: 'root', passwordHash: await hashPassword('admin password'), role: 'admin' })
  for (const name of ['kid', 'teen', 'squeamish', 'streamer']) await User.create({ username: name, passwordHash: await hashPassword('password ' + name), role: 'user' })
  for (const name of ['root', 'kid', 'teen', 'squeamish', 'streamer']) {
    tokens[name] = (await request(app).post('/api/v2/login').send({ username: name, password: name === 'root' ? 'admin password' : 'password ' + name })).body.token
  }
})
afterAll(() => sequelize.close())

const setAccess = async (username: string, access: Record<string, unknown>) => {
  const user = (await User.findOne({ where: { username } }))!
  const res = await request(app).patch(`/api/v2/admin/users/${user.get('id')}`).set(as('root')).send({ access })
  expect(res.status).toBe(200)
  return res.body
}

describe('per-person access', () => {
  it('keeps tags from metadata, and admins edit a book’s rating and tags', async () => {
    const tags = (await request(app).get('/api/v2/admin/tags').set(as('root'))).body.tags
    expect(tags).toEqual([
      { tag: 'fairy tales', books: 1 },
      { tag: 'horror', books: 1 },
      { tag: 'suspense', books: 1 }
    ])
    const put = await request(app).put(`/api/v2/admin/works/${ids['Night Thriller']}/access`).set(as('root')).send({ ageRating: 16, tags: ['Horror', 'Suspense', 'Night'] })
    expect(put.body).toEqual({ ageRating: 16, tags: ['horror', 'night', 'suspense'] })
    expect((await request(app).put(`/api/v2/admin/works/${ids['Night Thriller']}/access`).set(as('teen')).send({ ageRating: 0 })).status).toBe(403)
  })

  it('shows only the libraries someone is given', async () => {
    const res = await setAccess('kid', { allLibraries: false, libraryIds: [ids.kids] })
    expect(res.access).toMatchObject({ allLibraries: false, libraryIds: [ids.kids] })
    expect(titles(await request(app).get('/api/v2/works').set(as('kid')))).toEqual(['Picture Book', 'Unrated Tale'])
    expect((await request(app).get('/api/v2/libraries').set(as('kid'))).body.libraries.map((l: { name: string }) => l.name)).toEqual(['Kids'])
    expect((await request(app).get(`/api/v2/works/${ids['Night Thriller']}`).set(as('kid'))).status).toBe(404)
    const file = (await File.findOne({ where: { path: path.join(dir, 'thriller.epub') } }))!
    expect((await request(app).get(`/api/v2/files/${file.get('id')}`).set(as('kid'))).status).toBe(404)
    expect((await request(app).get(`/api/v2/files/${file.get('id')}`).set(as('teen'))).status).toBe(200)
    // Series and author pages count and list only what they can see.
    const series = (await request(app).get('/api/v2/series').set(as('kid'))).body.series
    expect(series).toEqual([expect.objectContaining({ name: 'Shared Series', books: 2 })])
    // The covers shown with a series are only of books they can see.
    expect(series[0].covers).toHaveLength(2)
    for (const id of series[0].covers) expect(['Picture Book', 'Unrated Tale'].map((t) => ids[t])).toContain(id)
    expect((await request(app).get(`/api/v2/series/${series[0].id}`).set(as('kid'))).body.works).toHaveLength(2)
    // So do smart shelves, and the legacy app API.
    const shelf = await request(app).post('/api/v2/shelves').set(as('kid')).send({ name: 'All', kind: 'smart', rules: {} })
    expect((await request(app).get(`/api/v2/shelves/${shelf.body.id}`).set(as('kid'))).body.total).toBe(2)
    expect((await request(app).get(`/api/libraries/${ids.grown}/items`).set(as('kid'))).status).toBe(404)
    expect((await request(app).get(`/api/items/${ids['Night Thriller']}`).set(as('kid'))).status).toBe(404)
    expect((await request(app).get('/api/libraries').set(as('kid'))).body.libraries).toHaveLength(1)
  })

  it('limits by age rating, with or without unrated books', async () => {
    await setAccess('teen', { maxAgeRating: 13 })
    expect(titles(await request(app).get('/api/v2/works').set(as('teen')))).toEqual(['Picture Book', 'Unrated Tale'])
    await setAccess('teen', { includeUnrated: false })
    expect(titles(await request(app).get('/api/v2/works').set(as('teen')))).toEqual(['Picture Book'])
    expect(ageFromRating('Teen')).toBe(13)
    expect(ageFromRating('Mature 17+')).toBe(17)
    expect(ageFromRating('Rating Pending')).toBeNull()
  })

  it('hides books with a hidden tag, whatever its case', async () => {
    await setAccess('squeamish', { hiddenTags: ['HORROR'] })
    expect(titles(await request(app).get('/api/v2/works').set(as('squeamish')))).toEqual(['Picture Book', 'Unrated Tale'])
    expect((await request(app).get(`/api/v2/works/${ids['Night Thriller']}`).set(as('squeamish'))).status).toBe(404)
  })

  it('turns off downloads and e-reader sync, while books still open', async () => {
    await setAccess('streamer', { canDownload: false })
    const me = await request(app).get('/api/v2/me').set(as('streamer'))
    expect(me.body.canDownload).toBe(false)
    const file = (await File.findOne({ where: { path: path.join(dir, 'picture.epub') } }))!
    expect((await request(app).get(`/api/v2/files/${file.get('id')}`).set(as('streamer'))).status).toBe(200)
    expect((await request(app).get(`/api/v2/files/${file.get('id')}?download=1`).set(as('streamer'))).status).toBe(403)
    const saved = await request(app).get(`/api/v2/files/${file.get('id')}?download=1`).set(as('teen'))
    expect(saved.headers['content-disposition']).toMatch(/attachment; filename="?picture.epub"?/)
    expect((await request(app).get('/opds').set(as('streamer'))).status).toBe(403)
    expect((await request(app).get('/api/me').set(as('streamer'))).body.permissions.download).toBe(false)
  })

  it('kids mode shows only rated children’s books, locks with a PIN and blocks changes', async () => {
    expect((await request(app).post('/api/v2/physical/rooms').set(as('root')).send({ name: 'Den' })).status).toBe(201)
    const on = await request(app).post('/api/v2/account/kids-mode').set(as('root')).send({ on: true, pin: '2468' })
    expect(on.body.kidsMode).toBe(true)
    // Even an admin sees only books rated for the kids mode age (12 by default), and can't change things.
    expect(titles(await request(app).get('/api/v2/works').set(as('root')))).toEqual(['Picture Book'])
    expect((await request(app).post('/api/v2/physical/rooms').set(as('root')).send({ name: 'Den 2' })).status).toBe(403)
    expect((await request(app).get('/api/v2/admin/users').set(as('root'))).status).toBe(403)
    expect((await request(app).get('/api/v2/podcasts').set(as('root'))).status).toBe(403)
    expect((await request(app).post('/api/v2/account/kids-mode').set(as('root')).send({ on: false, pin: '1111' })).status).toBe(401)
    const off = await request(app).post('/api/v2/account/kids-mode').set(as('root')).send({ on: false, pin: '2468' })
    expect(off.body.kidsMode).toBe(false)
    expect(titles(await request(app).get('/api/v2/works').set(as('root')))).toHaveLength(3)
  })

  it('shows every limit on the Admin page, and a restricted person with no libraries sees nothing', async () => {
    const users = (await request(app).get('/api/v2/admin/users').set(as('root'))).body.users
    expect(users.find((u: { username: string }) => u.username === 'squeamish').access).toMatchObject({ hiddenTags: ['horror'], allLibraries: true, canDownload: true })
    await setAccess('kid', { libraryIds: [] })
    expect((await request(app).get('/api/v2/works').set(as('kid'))).body.total).toBe(0)
  })
})

describe('search, notifications and read-aloud follow access', () => {
  beforeAll(async () => {
    await setAccess('streamer', { allLibraries: false, libraryIds: [ids.kids] })
    // Passages as if the text index had read two of the books.
    for (const [title, file] of [['Picture Book', 'picture.epub'], ['Night Thriller', 'thriller.epub']]) {
      const f = (await File.findOne({ where: { path: path.join(dir, file) } }))!
      const tf = await BookTextFile.create({ fileId: f.get('id'), workId: ids[title], status: 'done', passages: 1, indexedAt: new Date() })
      await BookText.create({ textFileId: tf.get('id'), workId: ids[title], seq: 1, text: 'A lantern in the dark', norm: 'a lantern in the dark' })
    }
  })

  it('search finds only books, people and passages someone may see', async () => {
    const res = await request(app).get('/api/v2/search?q=shared').set(as('streamer'))
    expect(titles(res)).toEqual(['Picture Book', 'Unrated Tale'])
    expect(res.body.authors).toEqual([expect.objectContaining({ name: 'Shared Author', books: 2 })])
    const inside = await request(app).get('/api/v2/search?q=lantern').set(as('streamer'))
    expect(inside.body.inside.map((h: { workId: string }) => h.workId)).toEqual([ids['Picture Book']])
    expect((await request(app).get(`/api/v2/search/inside/${ids['Night Thriller']}?q=lantern`).set(as('streamer'))).body.hits).toEqual([])
    expect((await request(app).get('/api/v2/search?q=lantern').set(as('root'))).body.inside).toHaveLength(2)
    expect((await request(app).get('/api/v2/search/status').set(as('streamer'))).status).toBe(403)
  })

  it('new-book notifications skip people who may not see the book', async () => {
    const before = async (who: string) => Notification.count({ where: { userId: (await User.findOne({ where: { username: who } }))!.get('id') } })
    const [rootBefore, streamerBefore] = [await before('root'), await before('streamer')]
    await publish({ event: 'library.added', title: 'New book added', workId: ids['Night Thriller'] })
    expect(await before('root')).toBe(rootBefore + 1)
    expect(await before('streamer')).toBe(streamerBefore)
  })

  it('read-aloud audiobooks of a hidden book are not found', async () => {
    expect((await request(app).get(`/api/v2/works/${ids['Night Thriller']}/narrations`).set(as('streamer'))).status).toBe(404)
    expect((await request(app).get(`/api/v2/works/${ids['Picture Book']}/narrations`).set(as('streamer'))).status).toBe(200)
    expect((await request(app).get(`/api/v2/journal/works/${ids['Night Thriller']}`).set(as('streamer'))).status).toBe(404)
    expect((await request(app).get(`/api/v2/journal/works/${ids['Picture Book']}`).set(as('streamer'))).status).toBe(200)
  })
})
