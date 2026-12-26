import { writeFileSync } from 'node:fs'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { hashPassword, newApiKey } from '../src/auth/index.js'
import { addWork } from '../src/library/catalog.js'
import { ApiKey, Library, ReadingShelf, ReadingShelfItem, Series, User, UserLibraryGrant, Work, WorkSeries } from '../src/model/index.js'
import { forgetComicIndexes } from '../src/outside/comic-server.js'
import { resetOutsideSettingsCache } from '../src/outside/settings.js'
import { forgetRememberedLogins } from '../src/sync/auth.js'
import { png, zip } from './helpers/archives.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

// The comic reader API other apps already speak, mounted under its own prefix.
const BASE = '/komga' // leak-scan:allow
const dir = tempDir('outside-comics')
let app: ReturnType<typeof createApp>
let sequelize: Awaited<ReturnType<typeof freshDatabase>>
let admin: Awaited<ReturnType<typeof userWithToken>>
const basic = (name: string, secret: string) => ({ Authorization: 'Basic ' + Buffer.from(`${name}:${secret}`).toString('base64') })
const ids: Record<string, string> = {}
let comicsId = ''
let adultId = ''

async function comic(title: string, libraryId: string, extra: { series?: string; position?: string; ageRating?: number; pages?: number } = {}) {
  const file = path.join(dir, `${title}.cbz`)
  const entries: Record<string, Uint8Array> = {}
  for (let i = 1; i <= (extra.pages ?? 3); i++) entries[`p${String(i).padStart(2, '0')}.png`] = png(i * 10, 0, 0)
  writeFileSync(file, zip(entries))
  const work = await addWork(sequelize, {
    title,
    series: extra.series ? [{ name: extra.series, position: extra.position }] : [],
    contributors: [{ name: 'Ada Example', role: 'writer' }],
    editions: [{ format: 'comic', holdings: [{ kind: 'local', libraryId, files: [{ path: file, size: 2048 }] }] }]
  })
  if (extra.ageRating != null) await work.update({ ageRating: extra.ageRating })
  ids[title] = work.get('id') as string
}

async function apiKey(userId: string, readOnly = false) {
  const made = newApiKey()
  await ApiKey.create({ userId, name: 'comic app', prefix: made.prefix, keyHash: made.keyHash, readOnly })
  return made.key
}

beforeAll(async () => {
  sequelize = await freshDatabase()
  resetOutsideSettingsCache()
  forgetComicIndexes()
  forgetRememberedLogins()
  app = createApp(sequelize)
  admin = await userWithToken('boss')
  comicsId = (await Library.create({ name: 'Comics', type: 'comics', folders: [dir] })).get('id') as string
  adultId = (await Library.create({ name: 'Late Night', type: 'manga', folders: [dir] })).get('id') as string
  const booksId = (await Library.create({ name: 'Books', type: 'books', folders: [dir] })).get('id') as string
  await comic('Harbor 1', comicsId, { series: 'Harbor', position: '1' })
  await comic('Harbor 2', comicsId, { series: 'Harbor', position: '2', pages: 4 })
  await comic('Harbor 10', comicsId, { series: 'Harbor', position: '10' })
  await comic('Lone Lantern', comicsId)
  await comic('Grim Night', comicsId, { ageRating: 18 })
  await comic('Midnight 1', adultId, { series: 'Midnight', position: '1', ageRating: 18 })
  await addWork(sequelize, { title: 'A Novel', editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId: booksId, files: [{ path: path.join(dir, 'novel.epub') }] }] }] })
})
afterAll(() => sequelize.close())

describe('signing in', () => {
  it('asks for a sign-in, and takes a password, an API key or a token', async () => {
    const none = await request(app).get(`${BASE}/api/v1/libraries`)
    expect(none.status).toBe(401)
    expect(none.headers['www-authenticate']).toMatch(/^Basic /)
    const reader = await User.create({ username: 'reader', role: 'user', passwordHash: await hashPassword('reader password') })
    expect((await request(app).get(`${BASE}/api/v1/libraries`).set(basic('reader', 'wrong'))).status).toBe(401)
    expect((await request(app).get(`${BASE}/api/v1/libraries`).set(basic('reader', 'reader password'))).status).toBe(200)
    const key = await apiKey(reader.get('id') as string)
    expect((await request(app).get(`${BASE}/api/v1/libraries`).set('X-API-Key', key)).status).toBe(200)
    expect((await request(app).get(`${BASE}/api/v1/libraries`).set(basic('reader', key))).status).toBe(200)
    // Someone else's key under this name is refused.
    expect((await request(app).get(`${BASE}/api/v1/libraries`).set(basic('boss', key))).status).toBe(401)
    expect((await request(app).get(`${BASE}/api/v1/libraries`).set(admin.auth)).status).toBe(200)
    const me = await request(app).get(`${BASE}/api/v2/users/me`).set('X-API-Key', key)
    expect(me.body).toMatchObject({ email: 'reader', roles: expect.arrayContaining(['USER', 'PAGE_STREAMING', 'FILE_DOWNLOAD']), sharedAllLibraries: true })
    expect(me.body.roles).not.toContain('ADMIN')
  })

  it('refuses a turned-off account, a revoked key, and two-step accounts without a key', async () => {
    const gone = await User.create({ username: 'gone', role: 'user', passwordHash: await hashPassword('gone password'), disabled: true })
    expect((await request(app).get(`${BASE}/api/v1/libraries`).set(basic('gone', 'gone password'))).status).toBe(401)
    const key = await apiKey(gone.get('id') as string)
    expect((await request(app).get(`${BASE}/api/v1/libraries`).set('X-API-Key', key)).status).toBe(401)
    const careful = await User.create({ username: 'careful', role: 'user', passwordHash: await hashPassword('careful password'), totpEnabledAt: new Date() })
    expect((await request(app).get(`${BASE}/api/v1/libraries`).set(basic('careful', 'careful password'))).status).toBe(401)
    const carefulKey = await apiKey(careful.get('id') as string)
    expect((await request(app).get(`${BASE}/api/v1/libraries`).set(basic('careful', carefulKey))).status).toBe(200)
    await ApiKey.update({ revokedAt: new Date() }, { where: { userId: careful.get('id') } })
    expect((await request(app).get(`${BASE}/api/v1/libraries`).set('X-API-Key', carefulKey)).status).toBe(401)
  })
})

describe('browsing and reading', () => {
  it('lists comic libraries and series, with lone comics as one-book series', async () => {
    const libs = await request(app).get(`${BASE}/api/v1/libraries`).set(admin.auth)
    expect(libs.body.map((l: { name: string }) => l.name)).toEqual(['Comics', 'Late Night'])
    expect(libs.body[0].root).toBe('')
    const res = await request(app).get(`${BASE}/api/v1/series`).set(admin.auth)
    expect(res.body.content.map((s: { name: string }) => s.name)).toEqual(['Grim Night', 'Harbor', 'Lone Lantern', 'Midnight'])
    expect(res.body).toMatchObject({ totalElements: 4, totalPages: 1, first: true, last: true, number: 0 })
    const harbor = res.body.content[1]
    expect(harbor).toMatchObject({ booksCount: 3, booksUnreadCount: 3, oneshot: false, libraryId: comicsId })
    expect(res.body.content[2]).toMatchObject({ oneshot: true, booksCount: 1 })
    ids.harbor = harbor.id
    const paged = await request(app).get(`${BASE}/api/v1/series?size=3&page=1`).set(admin.auth)
    expect(paged.body.content.map((s: { name: string }) => s.name)).toEqual(['Midnight'])
    expect(paged.body).toMatchObject({ last: true, first: false, totalPages: 2 })
  })

  it('searches with the newer JSON form', async () => {
    const byWord = await request(app).post(`${BASE}/api/v1/series/list`).set(admin.auth).send({ fullTextSearch: 'harb' })
    expect(byWord.body.content.map((s: { name: string }) => s.name)).toEqual(['Harbor'])
    const byLibrary = await request(app)
      .post(`${BASE}/api/v1/series/list`)
      .set(admin.auth)
      .send({ condition: { allOf: [{ deleted: { operator: 'isFalse' } }, { anyOf: [{ libraryId: { operator: 'is', value: adultId } }] }] } })
    expect(byLibrary.body.content.map((s: { name: string }) => s.name)).toEqual(['Midnight'])
    const books = await request(app).post(`${BASE}/api/v1/books/list?sort=metadata.title,desc`).set(admin.auth).send({ condition: { seriesId: { operator: 'is', value: ids.harbor } } })
    expect(books.body.content.map((b: { name: string }) => b.name)).toEqual(['Harbor 10', 'Harbor 2', 'Harbor 1'])
  })

  it('lists a series in reading order and serves pages one at a time', async () => {
    const res = await request(app).get(`${BASE}/api/v1/series/${ids.harbor}/books?unpaged=true`).set(admin.auth)
    expect(res.body.content.map((b: { name: string }) => b.name)).toEqual(['Harbor 1', 'Harbor 2', 'Harbor 10'])
    const two = res.body.content[1]
    expect(two).toMatchObject({ number: 2, seriesTitle: 'Harbor', readProgress: null, media: { status: 'READY', pagesCount: 4, mediaProfile: 'DIVINA' }, metadata: { number: '2', numberSort: 2 } })
    expect(two.metadata.authors).toEqual([{ name: 'Ada Example', role: 'writer' }])
    expect(two.url).toBe('Harbor 2.cbz')
    const pages = await request(app).get(`${BASE}/api/v1/books/${two.id}/pages`).set(admin.auth)
    expect(pages.body.map((p: { number: number }) => p.number)).toEqual([1, 2, 3, 4])
    const page = await request(app).get(`${BASE}/api/v1/books/${two.id}/pages/2`).set(admin.auth).buffer(true)
    expect(page.status).toBe(200)
    expect(page.headers['content-type']).toBe('image/png')
    expect(Buffer.compare(page.body as Buffer, Buffer.from(png(20, 0, 0)))).toBe(0)
    expect((await request(app).get(`${BASE}/api/v1/books/${two.id}/pages/5`).set(admin.auth)).status).toBe(404)
    expect((await request(app).get(`${BASE}/api/v1/books/${two.id}/next`).set(admin.auth)).body.name).toBe('Harbor 10')
    expect((await request(app).get(`${BASE}/api/v1/books/${ids['Harbor 10']}/next`).set(admin.auth)).status).toBe(404)
    const file = await request(app).get(`${BASE}/api/v1/books/${two.id}/file`).set(admin.auth)
    expect(file.status).toBe(200)
    expect(file.headers['content-disposition']).toContain('Harbor 2.cbz')
  })

  it('saves read progress that the rest of the app sees', async () => {
    const book = ids['Harbor 2']
    expect((await request(app).patch(`${BASE}/api/v1/books/${book}/read-progress`).set(admin.auth).send({ page: 2 })).status).toBe(204)
    const got = await request(app).get(`${BASE}/api/v1/books/${book}`).set(admin.auth)
    expect(got.body.readProgress).toMatchObject({ page: 2, completed: false })
    const own = await request(app).get(`/api/v2/works/${book}`).set(admin.auth)
    const saved = Object.values(own.body.progress as Record<string, { fraction: number; locator: string }>)[0]
    expect(saved).toMatchObject({ fraction: 0.5, locator: 'page:2', finished: false })
    await request(app).patch(`${BASE}/api/v1/books/${ids['Harbor 1']}/read-progress`).set(admin.auth).send({ completed: true })
    const series = await request(app).get(`${BASE}/api/v1/series/${ids.harbor}`).set(admin.auth)
    expect(series.body).toMatchObject({ booksReadCount: 1, booksInProgressCount: 1, booksUnreadCount: 1 })
    const reading = await request(app).get(`${BASE}/api/v1/books?read_status=IN_PROGRESS`).set(admin.auth)
    expect(reading.body.content.map((b: { name: string }) => b.name)).toEqual(['Harbor 2'])
    // Finishing book 2 puts book 10 on deck.
    await request(app).patch(`${BASE}/api/v1/books/${book}/read-progress`).set(admin.auth).send({ page: 4 })
    const deck = await request(app).get(`${BASE}/api/v1/books/ondeck`).set(admin.auth)
    expect(deck.body.content.map((b: { name: string }) => b.name)).toEqual(['Harbor 10'])
    expect((await request(app).delete(`${BASE}/api/v1/series/${ids.harbor}/read-progress`).set(admin.auth)).status).toBe(204)
    expect((await request(app).get(`${BASE}/api/v1/series/${ids.harbor}`).set(admin.auth)).body.booksUnreadCount).toBe(3)
  })
})

describe('collections and read lists', () => {
  const names = (res: { body: { content: { name: string }[] } }) => res.body.content.map((x) => x.name)
  let shelfId = ''
  let arcId = ''

  beforeAll(async () => {
    // A shelf of the admin's with two comics of one series, a lone comic, and a novel.
    shelfId = (await ReadingShelf.create({ userId: admin.id, name: 'Favourites', kind: 'manual' })).get('id') as string
    const novel = (await request(app).get('/api/v2/works?format=ebook').set(admin.auth)).body.works[0].id as string
    for (const workId of [ids['Harbor 1'], ids['Harbor 2'], ids['Lone Lantern'], novel]) await ReadingShelfItem.create({ shelfId, workId })
    await ReadingShelf.create({ userId: admin.id, name: 'Novels only', kind: 'manual' }).then((s) => ReadingShelfItem.create({ shelfId: s.get('id'), workId: novel }))
    await ReadingShelf.create({ userId: admin.id, name: 'Unread comics', kind: 'smart', rules: { format: 'comic' } })
    // A story arc that runs across two series, out of title order, with one adults-only issue.
    arcId = (await Series.create({ name: 'Tide War', kind: 'arc', description: 'The crossover.' })).get('id') as string
    const order = [['Midnight 1', '1'], ['Harbor 10', '2'], ['Harbor 1', '3']]
    for (const [title, position] of order) await WorkSeries.create({ workId: ids[title], seriesId: arcId, position })
    await Series.create({ name: 'Empty Arc', kind: 'arc' })
    forgetComicIndexes()
  })

  it('shows the person\'s shelves as collections of series', async () => {
    const list = await request(app).get(`${BASE}/api/v1/collections`).set(admin.auth)
    // A shelf with no comics on it isn't a collection.
    expect(names(list)).toEqual(['Favourites', 'Unread comics'])
    const fav = list.body.content[0]
    expect(fav).toMatchObject({ id: shelfId, ordered: false, filtered: false })
    expect(fav.seriesIds).toHaveLength(2)
    expect((await request(app).get(`${BASE}/api/v1/collections/${shelfId}`).set(admin.auth)).body.name).toBe('Favourites')
    const series = await request(app).get(`${BASE}/api/v1/collections/${shelfId}/series`).set(admin.auth)
    expect(names(series)).toEqual(['Harbor', 'Lone Lantern'])
    expect(series.body.content[0].booksCount).toBe(3)
    expect((await request(app).get(`${BASE}/api/v1/collections/${shelfId}/thumbnail`).set(admin.auth)).status).toBe(200)
    const smart = list.body.content[1]
    expect(names(await request(app).get(`${BASE}/api/v1/collections/${smart.id}/series`).set(admin.auth))).toEqual(['Grim Night', 'Harbor', 'Lone Lantern', 'Midnight'])
    const of = await request(app).get(`${BASE}/api/v1/series/${ids.harbor}/collections`).set(admin.auth)
    expect(of.body.map((c: { name: string }) => c.name)).toEqual(['Favourites', 'Unread comics'])
    // The series list narrows to a collection, by the address or by the newer search.
    expect(names(await request(app).get(`${BASE}/api/v1/series?collection_id=${shelfId}`).set(admin.auth))).toEqual(['Harbor', 'Lone Lantern'])
    const searched = await request(app).post(`${BASE}/api/v1/series/list`).set(admin.auth).send({ condition: { collectionId: { operator: 'is', value: shelfId } } })
    expect(names(searched)).toEqual(['Harbor', 'Lone Lantern'])
    expect(names(await request(app).get(`${BASE}/api/v1/collections?search=fav`).set(admin.auth))).toEqual(['Favourites'])
  })

  it('shows story arcs as read lists in their own order', async () => {
    const list = await request(app).get(`${BASE}/api/v1/readlists`).set(admin.auth)
    expect(names(list)).toEqual(['Tide War'])
    expect(list.body.content[0]).toMatchObject({ id: arcId, summary: 'The crossover.', ordered: true, bookIds: [ids['Midnight 1'], ids['Harbor 10'], ids['Harbor 1']] })
    const books = await request(app).get(`${BASE}/api/v1/readlists/${arcId}/books`).set(admin.auth)
    expect(names(books)).toEqual(['Midnight 1', 'Harbor 10', 'Harbor 1'])
    // Each book stays in its own series; the arc is a second way to it.
    expect(books.body.content[1].seriesId).toBe(ids.harbor)
    const next = await request(app).get(`${BASE}/api/v1/readlists/${arcId}/books/${ids['Midnight 1']}/next`).set(admin.auth)
    expect(next.body.name).toBe('Harbor 10')
    expect((await request(app).get(`${BASE}/api/v1/readlists/${arcId}/books/${ids['Harbor 10']}/previous`).set(admin.auth)).body.name).toBe('Midnight 1')
    expect((await request(app).get(`${BASE}/api/v1/readlists/${arcId}/books/${ids['Harbor 1']}/next`).set(admin.auth)).status).toBe(404)
    expect((await request(app).get(`${BASE}/api/v1/books/${ids['Harbor 1']}/readlists`).set(admin.auth)).body.map((l: { name: string }) => l.name)).toEqual(['Tide War'])
    expect((await request(app).get(`${BASE}/api/v1/books/${ids['Lone Lantern']}/readlists`).set(admin.auth)).body).toEqual([])
    expect(names(await request(app).get(`${BASE}/api/v1/books?read_list_id=${arcId}&sort=metadata.title,asc`).set(admin.auth))).toEqual(['Harbor 1', 'Harbor 10', 'Midnight 1'])
  })

  it('holds only what each person may see, and nobody else\'s shelves', async () => {
    const teen = await User.create({ username: 'teen', role: 'user', allLibraries: false, maxAgeRating: 12, includeUnrated: true })
    await UserLibraryGrant.create({ userId: teen.get('id'), libraryId: comicsId })
    const auth = { 'X-API-Key': await apiKey(teen.get('id') as string) }
    expect((await request(app).get(`${BASE}/api/v1/collections`).set(auth)).body.content).toEqual([])
    expect((await request(app).get(`${BASE}/api/v1/collections/${shelfId}`).set(auth)).status).toBe(404)
    expect((await request(app).get(`${BASE}/api/v1/collections/${shelfId}/series`).set(auth)).status).toBe(404)
    const list = await request(app).get(`${BASE}/api/v1/readlists`).set(auth)
    // The adults-only issue from the other library is left out of the arc.
    expect(list.body.content[0].bookIds).toEqual([ids['Harbor 10'], ids['Harbor 1']])
    expect(names(await request(app).get(`${BASE}/api/v1/readlists/${arcId}/books`).set(auth))).toEqual(['Harbor 10', 'Harbor 1'])
    expect((await request(app).get(`${BASE}/api/v1/readlists/${arcId}/books/${ids['Harbor 10']}/previous`).set(auth)).status).toBe(404)
  })

  it('lets apps make, change and remove collections, which are the person\'s own shelves', async () => {
    const at = `${BASE}/api/v1/collections`
    const made = await request(app).post(at).set(admin.auth).send({ name: 'From an app', ordered: false, seriesIds: [ids.harbor] })
    expect(made.status).toBe(200)
    expect(made.body).toMatchObject({ name: 'From an app', seriesIds: [ids.harbor] })
    expect(await ReadingShelfItem.count({ where: { shelfId: made.body.id } })).toBe(3)
    const lone = (await request(app).get(`${at}/${shelfId}`).set(admin.auth)).body.seriesIds.find((id: string) => id !== ids.harbor) as string
    expect((await request(app).patch(`${at}/${made.body.id}`).set(admin.auth).send({ name: 'Renamed', seriesIds: [lone] })).status).toBe(204)
    expect((await request(app).get(`${at}/${made.body.id}`).set(admin.auth)).body).toMatchObject({ name: 'Renamed', seriesIds: [lone] })
    expect((await request(app).delete(`${at}/${made.body.id}`).set(admin.auth)).status).toBe(204)
    expect(await ReadingShelf.count({ where: { id: made.body.id } })).toBe(0)

    // Adding a series to a shelf leaves the issues and the novel already on it as they are.
    const midnight = (await request(app).get(`${BASE}/api/v1/books/${ids['Midnight 1']}`).set(admin.auth)).body.seriesId as string
    await request(app).patch(`${at}/${shelfId}`).set(admin.auth).send({ seriesIds: [ids.harbor, lone, midnight] })
    expect(await ReadingShelfItem.count({ where: { shelfId } })).toBe(5)
    // Removing it from the app takes the comics off and keeps the shelf for the novel.
    expect((await request(app).delete(`${at}/${shelfId}`).set(admin.auth)).status).toBe(204)
    expect(await ReadingShelf.count({ where: { id: shelfId } })).toBe(1)
    expect(await ReadingShelfItem.count({ where: { shelfId } })).toBe(1)

    const smart = await ReadingShelf.findOne({ where: { name: 'Unread comics' } })
    expect((await request(app).patch(`${at}/${smart!.get('id')}`).set(admin.auth).send({ seriesIds: [ids.harbor] })).status).toBe(400)
    expect((await request(app).post(at).set(admin.auth).send({ name: 'Nothing', seriesIds: ['nope'] })).status).toBe(400)
    const other = { 'X-API-Key': await apiKey((await User.create({ username: 'otto', role: 'user' })).get('id') as string) }
    expect((await request(app).delete(`${at}/${smart!.get('id')}`).set(other)).status).toBe(404)
  })

  it('lets members make, change and remove read lists, and nobody who can\'t see all of one', async () => {
    const at = `${BASE}/api/v1/readlists`
    const made = await request(app).post(at).set(admin.auth).send({ name: 'My order', summary: 'Mine.', ordered: true, bookIds: [ids['Harbor 2'], ids['Harbor 1']] })
    expect(made.body).toMatchObject({ name: 'My order', summary: 'Mine.', bookIds: [ids['Harbor 2'], ids['Harbor 1']] })
    // An issue with no file here isn't shown to the app, and isn't lost when the app saves the list.
    const unseen = (await Work.create({ title: 'Harbor 11', sortTitle: 'harbor 11' })).get('id') as string
    await WorkSeries.create({ workId: unseen, seriesId: made.body.id, position: '3' })
    expect((await request(app).patch(`${at}/${made.body.id}`).set(admin.auth).send({ bookIds: [ids['Harbor 1'], ids['Harbor 2'], ids['Harbor 10']] })).status).toBe(204)
    expect((await request(app).get(`${at}/${made.body.id}`).set(admin.auth)).body).toMatchObject({ name: 'My order', summary: 'Mine.', bookIds: [ids['Harbor 1'], ids['Harbor 2'], ids['Harbor 10']] })
    expect(await WorkSeries.count({ where: { seriesId: made.body.id, workId: unseen } })).toBe(1)
    expect((await request(app).delete(`${at}/${made.body.id}`).set(admin.auth)).status).toBe(204)
    expect(await Series.count({ where: { id: made.body.id } })).toBe(0)

    const teen = { 'X-API-Key': await apiKey((await User.findOne({ where: { username: 'teen' } }))!.get('id') as string) }
    expect((await request(app).delete(`${at}/${arcId}`).set(teen)).status).toBe(403)
    const guest = { 'X-API-Key': await apiKey((await User.create({ username: 'gus', role: 'guest' })).get('id') as string) }
    expect((await request(app).post(at).set(guest).send({ name: 'No', bookIds: [ids['Harbor 1']] })).status).toBe(403)
    expect(await Series.count({ where: { id: arcId } })).toBe(1)
  })
})

describe('what each person may see', () => {
  it('hides libraries, age-rated comics and downloads as the account says', async () => {
    const kid = await User.create({ username: 'kid', role: 'user', allLibraries: false, maxAgeRating: 12, includeUnrated: true, canDownload: false })
    const key = await apiKey(kid.get('id') as string)
    const auth = { 'X-API-Key': key }
    await UserLibraryGrant.create({ userId: kid.get('id'), libraryId: comicsId })
    const libs = await request(app).get(`${BASE}/api/v1/libraries`).set(auth)
    expect(libs.body.map((l: { name: string }) => l.name)).toEqual(['Comics'])
    const series = await request(app).get(`${BASE}/api/v1/series`).set(auth)
    expect(series.body.content.map((s: { name: string }) => s.name)).toEqual(['Harbor', 'Lone Lantern'])
    for (const hidden of [ids['Midnight 1'], ids['Grim Night']]) expect((await request(app).get(`${BASE}/api/v1/books/${hidden}/pages/1`).set(auth)).status).toBe(404)
    const hidden = ids['Grim Night']
    expect((await request(app).get(`${BASE}/api/v1/books/${hidden}`).set(auth)).status).toBe(404)
    expect((await request(app).get(`${BASE}/api/v1/books/${hidden}/pages/1`).set(auth)).status).toBe(404)
    expect((await request(app).get(`${BASE}/api/v1/books/${hidden}/thumbnail`).set(auth)).status).toBe(404)
    expect((await request(app).patch(`${BASE}/api/v1/books/${hidden}/read-progress`).set(auth).send({ page: 1 })).status).toBe(404)
    // Pages are reading; the whole file is a download.
    expect((await request(app).get(`${BASE}/api/v1/books/${ids['Harbor 1']}/pages/1`).set(auth)).status).toBe(200)
    expect((await request(app).get(`${BASE}/api/v1/books/${ids['Harbor 1']}/file`).set(auth)).status).toBe(403)
    expect((await request(app).get(`${BASE}/api/v2/users/me`).set(auth)).body.roles).not.toContain('FILE_DOWNLOAD')
    // Taking the library away works at once, with no wait for the list to refresh.
    await UserLibraryGrant.destroy({ where: { userId: kid.get('id') } })
    expect((await request(app).get(`${BASE}/api/v1/series`).set(auth)).body.content).toEqual([])
    expect((await request(app).get(`${BASE}/api/v1/books/${ids['Harbor 1']}/pages/1`).set(auth)).status).toBe(404)
  })

  it('lets a read-only key browse and search but not save progress', async () => {
    const key = await apiKey(admin.id, true)
    const auth = { 'X-API-Key': key }
    expect((await request(app).post(`${BASE}/api/v1/series/list`).set(auth).send({})).status).toBe(200)
    expect((await request(app).patch(`${BASE}/api/v1/books/${ids['Harbor 1']}/read-progress`).set(auth).send({ page: 1 })).status).toBe(403)
    expect((await request(app).post(`${BASE}/api/v1/series/${ids.harbor}/read-progress`).set(auth)).status).toBe(403)
  })

  it('can be turned off by an admin', async () => {
    const off = await request(app).put('/api/v2/admin/outside').set(admin.auth).send({ comics: false })
    expect(off.body).toMatchObject({ comics: false, managers: true })
    expect((await request(app).get(`${BASE}/api/v1/libraries`).set(admin.auth)).status).toBe(404)
    await request(app).put('/api/v2/admin/outside').set(admin.auth).send({ comics: true })
    expect((await request(app).get(`${BASE}/api/v1/libraries`).set(admin.auth)).status).toBe(200)
  })
})
