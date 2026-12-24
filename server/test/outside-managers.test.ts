import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { decrypt } from '../src/acquisition/secrets.js'
import { defineAcquisitionJobs } from '../src/acquisition/jobs.js'
import { want } from '../src/acquisition/wanted.js'
import { createApp } from '../src/app.js'
import { newApiKey } from '../src/auth/index.js'
import { JobQueue } from '../src/jobs/queue.js'
import { addWork } from '../src/library/catalog.js'
import { recordProvider } from '../src/library/metadata.js'
import { ApiKey, BookRequest, ClientConnection, Download, Follow, IndexerConnection, Job, Library, User, UserLibraryGrant, WantedItem } from '../src/model/index.js'
import { forgetManagerCatalogues } from '../src/outside/book-manager.js'
import { resetOutsideSettingsCache } from '../src/outside/settings.js'
import { BUILTIN_PLUGINS } from '../src/plugins/builtin/index.js'
import { PluginHost } from '../src/plugins/host.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

// The book-manager API that dashboards, remotes and indexer managers already speak.
const BASE = '/arr'
const dir = tempDir('outside-managers')
const pluginsDir = tempDir('outside-managers-plugins')
const host = new PluginHost({ folder: pluginsDir, builtins: BUILTIN_PLUGINS, timeoutMs: 15_000 })
const queue = new JobQueue()
let app: ReturnType<typeof createApp>
let sequelize: Awaited<ReturnType<typeof freshDatabase>>
let admin: Awaited<ReturnType<typeof userWithToken>>
let adminKey = ''
let booksId = ''
let otherId = ''
const works: Record<string, string> = {}

async function keyFor(userId: string, readOnly = false) {
  const made = newApiKey()
  await ApiKey.create({ userId, name: 'dashboard', prefix: made.prefix, keyHash: made.keyHash, readOnly })
  return made.key
}
const get = (url: string, key = adminKey) => request(app).get(`${BASE}${url}`).set('X-Api-Key', key)
const fresh = () => forgetManagerCatalogues()

beforeAll(async () => {
  sequelize = await freshDatabase()
  resetOutsideSettingsCache()
  fresh()
  mkdirSync(path.join(pluginsDir, 'test.catalogue'))
  writeFileSync(path.join(pluginsDir, 'test.catalogue', 'manifest.json'), JSON.stringify({ id: 'test.catalogue', name: 'Test catalogue', version: '1.0.0', sdk: 1, provides: ['metadata-provider'], permissions: [] }))
  writeFileSync(
    path.join(pluginsDir, 'test.catalogue', 'index.js'),
    `export default { register(api) { api.register('metadata-provider', { async search(q) {
      return q.title ? [{ title: q.title, authors: ['Ada Example'], isbn: '9780000000019', publishedDate: '2026-02-10', confidence: 0.9 }] : []
    } }) } }`
  )
  await host.discover()
  await host.enable('test.catalogue', [])
  for (const id of ['builtin.open-library', 'builtin.google-books', 'builtin.audible-catalog']) await host.disable(id)
  defineAcquisitionJobs(queue, sequelize, host, () => ['test.catalogue'], { reschedule: false })
  app = createApp(sequelize, { queue, plugins: host })
  admin = await userWithToken('boss')
  adminKey = await keyFor(admin.id)
  booksId = (await Library.create({ name: 'Books', type: 'books', folders: [dir] })).get('id') as string
  otherId = (await Library.create({ name: 'Study', type: 'books', folders: [dir] })).get('id') as string
  const book = async (title: string, author: string, libraryId: string | null, format: 'ebook' | 'audiobook' = 'ebook', ageRating?: number) => {
    const w = await addWork(sequelize, {
      title,
      contributors: [{ name: author, role: 'author' }],
      editions: libraryId ? [{ format, releaseDate: '2025-03-01', holdings: [{ kind: 'local', libraryId, files: [{ path: path.join(dir, `${title}.${format === 'ebook' ? 'epub' : 'm4b'}`) }] }] }] : []
    })
    if (ageRating != null) await w.update({ ageRating })
    works[title] = w.get('id') as string
  }
  await book('Quiet Harbor', 'Ada Example', booksId)
  await book('Brass Horizon', 'Ada Example', booksId)
  await book('Study Notes', 'Bo Sample', otherId)
  await book('Grim Tales', 'Bo Sample', booksId, 'ebook', 18)
  await book('Spoken Word', 'Cy Voice', booksId, 'audiobook')
  await book('Not Here Yet', 'Ada Example', null)
  await want({ workId: works['Not Here Yet'], format: 'ebook', libraryId: booksId, releaseDate: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10) })
})
afterAll(async () => {
  await host.close()
  await sequelize.close()
})

describe('signing in', () => {
  it('takes an API key in the header or the address, and nothing else', async () => {
    const none = await request(app).get(`${BASE}/api/v1/system/status`)
    expect(none.status).toBe(401)
    expect(none.body.message).toBeTruthy()
    expect((await request(app).get(`${BASE}/api/v1/system/status`).set('X-Api-Key', 'bnx_000000000000_nope')).status).toBe(401)
    const ok = await get('/api/v1/system/status')
    expect(ok.body).toMatchObject({ appName: 'Biblionox', version: expect.stringMatching(/^\d+\.\d+/) })
    expect((await request(app).get(`${BASE}/api/v1/system/status?apikey=${adminKey}`)).status).toBe(200)
    await ApiKey.update({ revokedAt: new Date() }, { where: { name: 'gone' } })
  })
})

describe('what dashboards and remotes read', () => {
  it('lists books with whole-number ids that stay the same, one manager per format', async () => {
    const res = await get('/api/v1/book')
    expect(res.body.map((b: { title: string }) => b.title)).toEqual(['Brass Horizon', 'Grim Tales', 'Not Here Yet', 'Quiet Harbor', 'Study Notes'])
    const quiet = res.body.find((b: { title: string }) => b.title === 'Quiet Harbor')
    expect(quiet).toMatchObject({ id: expect.any(Number), authorId: expect.any(Number), foreignBookId: works['Quiet Harbor'], monitored: false, statistics: { bookFileCount: 1 }, author: { authorName: 'Ada Example' } })
    expect(quiet.releaseDate).toBe('2025-03-01T00:00:00.000Z')
    const missing = res.body.find((b: { title: string }) => b.title === 'Not Here Yet')
    expect(missing).toMatchObject({ monitored: true, statistics: { bookFileCount: 0 } })
    fresh()
    const again = await get('/api/v1/book')
    expect(again.body.find((b: { title: string }) => b.title === 'Quiet Harbor').id).toBe(quiet.id)
    const one = await get(`/api/v1/book/${quiet.id}`)
    expect(one.body).toMatchObject({ title: 'Quiet Harbor', author: { authorName: 'Ada Example', statistics: { bookCount: 3, availableBookCount: 2 } } })
    expect((await get('/api/v1/book/999999')).status).toBe(404)
    const audio = await request(app).get(`${BASE}/audiobooks/api/v1/book`).set('X-Api-Key', adminKey)
    expect(audio.body.map((b: { title: string }) => b.title)).toEqual(['Spoken Word'])
    expect((await request(app).get(`${BASE}/comics/api/v1/book`).set('X-Api-Key', adminKey)).body).toEqual([])
  })

  it('lists authors, wanted books, the calendar and the stand-ins apps ask for', async () => {
    const authors = await get('/api/v1/author')
    expect(authors.body.map((a: { authorName: string }) => a.authorName)).toEqual(['Ada Example', 'Bo Sample'])
    const ada = authors.body[0]
    expect(ada.statistics).toMatchObject({ bookCount: 3, availableBookCount: 2, totalBookCount: 3 })
    expect((await get(`/api/v1/book?authorId=${ada.id}`)).body).toHaveLength(3)
    const wanted = await get('/api/v1/wanted/missing?pageSize=50')
    expect(wanted.body).toMatchObject({ page: 1, pageSize: 50, totalRecords: 1 })
    expect(wanted.body.records[0].title).toBe('Not Here Yet')
    const start = new Date(Date.now() - 7 * 86_400_000).toISOString()
    const end = new Date(Date.now() + 7 * 86_400_000).toISOString()
    const calendar = await get(`/api/v1/calendar?start=${start}&end=${end}`)
    expect(calendar.body.map((b: { title: string }) => b.title)).toEqual(['Not Here Yet'])
    expect((await get('/api/v1/queue/status')).body).toMatchObject({ totalCount: 0, errors: false })
    expect((await get('/api/v1/qualityprofile')).body[0]).toMatchObject({ id: expect.any(Number), name: 'Default' })
    const roots = await get('/api/v1/rootfolder')
    // Library names stand in for folders; real paths stay on the server.
    expect(roots.body.map((f: { path: string }) => f.path)).toEqual(['/Books', '/Study'])
    expect(JSON.stringify(roots.body)).not.toContain(dir)
    expect((await get('/api/v1/health')).body).toEqual([])
    expect((await get('/api/v1/nothing-here')).status).toBe(404)
  })

  it('shows downloads in the queue and in history', async () => {
    const client = await ClientConnection.create({ name: 'Box', pluginId: 'builtin.qbittorrent', settings: {} })
    const wanted = await WantedItem.findOne({ where: { workId: works['Not Here Yet'] } })
    const d = await Download.create({ wantedId: wanted!.get('id'), workId: works['Not Here Yet'], format: 'ebook', clientId: client.get('id'), protocol: 'torrent', title: 'Ada Example - Not Here Yet [EPUB]', guid: 'g1', release: { size: 1000 }, status: 'downloading', progress: 0.25, origin: 'auto' })
    const q = await get('/api/v1/queue')
    expect(q.body.totalRecords).toBe(1)
    expect(q.body.records[0]).toMatchObject({ title: 'Ada Example - Not Here Yet [EPUB]', status: 'downloading', size: 1000, sizeleft: 750, downloadClient: 'Box', protocol: 'torrent' })
    expect((await get('/api/v1/queue/status')).body.totalCount).toBe(1)
    d.set('status', 'imported')
    await d.save()
    expect((await get('/api/v1/queue')).body.totalRecords).toBe(0)
    expect((await get('/api/v1/history')).body.records[0]).toMatchObject({ eventType: 'bookFileImported', sourceTitle: 'Ada Example - Not Here Yet [EPUB]' })
  })
})

describe('what each person may see and do', () => {
  let limited = ''
  let guest = ''
  let requester = ''
  beforeAll(async () => {
    const u = await User.create({ username: 'limited', role: 'user', allLibraries: false, maxAgeRating: 12, includeUnrated: true })
    await UserLibraryGrant.create({ userId: u.get('id'), libraryId: booksId })
    limited = await keyFor(u.get('id') as string)
    guest = await keyFor((await User.create({ username: 'visitor', role: 'guest' })).get('id') as string)
    requester = await keyFor((await User.create({ username: 'asker', role: 'requester' })).get('id') as string)
  })

  it('leaves out other libraries and books over the age limit', async () => {
    const res = await get('/api/v1/book', limited)
    expect(res.body.map((b: { title: string }) => b.title)).toEqual(['Brass Horizon', 'Not Here Yet', 'Quiet Harbor'])
    const authors = await get('/api/v1/author', limited)
    expect(authors.body.map((a: { authorName: string }) => a.authorName)).toEqual(['Ada Example'])
    expect((await get('/api/v1/rootfolder', limited)).body.map((f: { path: string }) => f.path)).toEqual(['/Books'])
    const all = await get('/api/v1/book')
    const hidden = all.body.find((b: { title: string }) => b.title === 'Grim Tales').id
    expect((await get(`/api/v1/book/${hidden}`, limited)).status).toBe(404)
    expect((await get(`/api/v1/mediacover/book/${hidden}/cover.jpg`, limited)).status).toBe(404)
  })

  it('keeps indexers for admins and searches for members', async () => {
    expect((await get('/api/v1/indexer', limited)).status).toBe(403)
    expect((await get('/api/v1/indexer/schema', guest)).status).toBe(403)
    expect((await request(app).post(`${BASE}/api/v1/command`).set('X-Api-Key', guest).send({ name: 'MissingBookSearch' })).status).toBe(403)
    expect((await request(app).post(`${BASE}/api/v1/command`).set('X-Api-Key', requester).send({ name: 'MissingBookSearch' })).status).toBe(403)
    const before = await Job.count()
    const run = await request(app).post(`${BASE}/api/v1/command`).set('X-Api-Key', limited).send({ name: 'MissingBookSearch' })
    expect(run.status).toBe(201)
    expect(run.body).toMatchObject({ name: 'MissingBookSearch', status: 'completed' })
    expect(await Job.count()).toBe(before + 1)
    // Housekeeping commands are accepted and do nothing.
    expect((await request(app).post(`${BASE}/api/v1/command`).set('X-Api-Key', limited).send({ name: 'RefreshAuthor' })).status).toBe(201)
    expect(await Job.count()).toBe(before + 1)
    expect((await get(`/api/v1/command/${run.body.id}`)).body.name).toBe('MissingBookSearch')
  })

  it('refuses every change from a read-only key', async () => {
    const readOnly = await keyFor(admin.id, true)
    expect((await get('/api/v1/book', readOnly)).status).toBe(200)
    expect((await request(app).post(`${BASE}/api/v1/command`).set('X-Api-Key', readOnly).send({ name: 'MissingBookSearch' })).status).toBe(403)
    expect((await request(app).post(`${BASE}/api/v1/book`).set('X-Api-Key', readOnly).send({ title: 'Anything' })).status).toBe(403)
    expect((await request(app).post(`${BASE}/api/v1/indexer`).set('X-Api-Key', readOnly).send({})).status).toBe(403)
  })

  it('turns "add a book" into a request, with the usual rules', async () => {
    const found = await get('/api/v1/book/lookup?term=Lantern%20Street', requester)
    expect(found.body[0]).toMatchObject({ title: 'Lantern Street', foreignBookId: 'isbn:9780000000019', author: { authorName: 'Ada Example' } })
    expect((await request(app).post(`${BASE}/api/v1/book`).set('X-Api-Key', guest).send(found.body[0])).status).toBe(400)
    // A requester's ask waits for an admin; nothing is wanted yet.
    const asked = await request(app).post(`${BASE}/api/v1/book`).set('X-Api-Key', requester).send(found.body[0])
    expect(asked.status).toBe(201)
    const pending = await BookRequest.findOne({ where: { title: 'Lantern Street' } })
    expect(pending!.get()).toMatchObject({ status: 'pending', author: 'Ada Example', isbn: '9780000000019', format: 'ebook' })
    expect(await WantedItem.count({ where: { requestId: pending!.get('id') } })).toBe(0)
    // A member's ask is approved at once and joins the wanted list, as an audiobook on that address.
    const before = await Job.count()
    const added = await request(app).post(`${BASE}/audiobooks/api/v1/book`).set('X-Api-Key', limited).send({ ...found.body[0], title: 'Harbor Lights' })
    expect(added.status).toBe(201)
    expect(added.body).toMatchObject({ title: 'Harbor Lights', monitored: true, id: expect.any(Number) })
    expect((await BookRequest.findOne({ where: { title: 'Harbor Lights' } }))!.get()).toMatchObject({ status: 'approved', format: 'audiobook' })
    expect(await Job.count()).toBe(before + 1)
    // Taking it off the list stops the search and deletes nothing.
    const off = await request(app).delete(`${BASE}/audiobooks/api/v1/book/${added.body.id}`).set('X-Api-Key', limited)
    expect(off.status).toBe(200)
    expect((await WantedItem.findOne({ where: { format: 'audiobook' } }))!.get('status')).toBe('ignored')
  })

  it('turns "add an author" into a follow, for members only', async () => {
    expect((await request(app).post(`${BASE}/api/v1/author`).set('X-Api-Key', requester).send({ authorName: 'Ada Example' })).status).toBe(403)
    const res = await request(app).post(`${BASE}/api/v1/author`).set('X-Api-Key', limited).send({ authorName: 'Ada Example', rootFolderPath: '/Books' })
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({ authorName: 'Ada Example', monitored: true })
    expect((await Follow.findOne({ where: { name: 'Ada Example' } }))!.get()).toMatchObject({ kind: 'author', libraryId: booksId, formats: ['ebook'] })
    // A library the account can't use is refused.
    expect((await request(app).post(`${BASE}/api/v1/author`).set('X-Api-Key', limited).send({ authorName: 'Bo Sample', rootFolderPath: '/Study' })).status).toBe(201)
    expect((await Follow.findOne({ where: { name: 'Bo Sample' } }))!.get('libraryId')).toBeNull()
  })
})

describe('editing a book\'s details', () => {
  const put = (id: number, body: object, key = adminKey) => request(app).put(`${BASE}/api/v1/book/${id}`).set('X-Api-Key', key).send(body)
  const one = async (title: string) => {
    fresh()
    const row = (await get('/api/v1/book')).body.find((b: { title: string }) => b.title === title)
    return (await get(`/api/v1/book/${row.id}`)).body as { id: number; title: string; overview: string; genres: string[]; releaseDate: string; monitored: boolean }
  }

  it('saves a new title, description, release date and genres as the app\'s own edits', async () => {
    const book = await one('Brass Horizon')
    expect(book).toMatchObject({ overview: '', genres: [] })
    const res = await put(book.id, { ...book, title: 'Brass Horizons', overview: 'A voyage west.', releaseDate: '2024-06-05T00:00:00Z', genres: ['Adventure', 'Sea stories'] })
    expect(res.status).toBe(202)
    expect(res.body).toMatchObject({ id: book.id, title: 'Brass Horizons', overview: 'A voyage west.', genres: ['Adventure', 'Sea stories'], releaseDate: '2024-06-05T00:00:00.000Z' })
    // The app shows the same, and knows a person made the change.
    const meta = (await request(app).get(`/api/v2/works/${works['Brass Horizon']}/metadata`).set(admin.auth)).body
    expect(meta.effective).toMatchObject({ title: 'Brass Horizons', description: 'A voyage west.', publishedDate: '2024-06-05', genres: ['Adventure', 'Sea stories'] })
    expect(meta.effective.sources.title).toBe('user')
    expect((await one('Brass Horizons')).overview).toBe('A voyage west.')
  })

  it('changes nothing when a book comes back as it was, or with the blanks a list has', async () => {
    const book = await one('Brass Horizons')
    const before = (await request(app).get(`/api/v2/works/${works['Brass Horizon']}/metadata`).set(admin.auth)).body.effective
    expect((await put(book.id, book)).status).toBe(202)
    // A row from the list has no description or genres; saving it must not wipe them.
    const fromList = (await get('/api/v1/book')).body.find((b: { id: number }) => b.id === book.id)
    expect(fromList).toMatchObject({ overview: '', genres: [] })
    expect((await put(book.id, fromList)).body).toMatchObject({ overview: 'A voyage west.', genres: ['Adventure', 'Sea stories'] })
    expect((await request(app).get(`/api/v2/works/${works['Brass Horizon']}/metadata`).set(admin.auth)).body.effective).toEqual(before)
  })

  it('is for admins; members can still switch a book between wanted and not', async () => {
    const member = await keyFor((await User.create({ username: 'reader', role: 'user' })).get('id') as string)
    const book = await one('Quiet Harbor')
    const refused = await put(book.id, { ...book, title: 'Loud Harbor' }, member)
    expect(refused.status).toBe(403)
    expect(refused.body.message).toMatch(/admin/i)
    expect((await one('Quiet Harbor')).title).toBe('Quiet Harbor')
    const wanted = await put(book.id, { ...book, monitored: true }, member)
    expect(wanted.status).toBe(202)
    expect(wanted.body.monitored).toBe(true)
    expect((await one('Quiet Harbor')).monitored).toBe(true)
    expect((await put(book.id, { ...book, title: 'Loud Harbor' }, await keyFor(admin.id, true))).status).toBe(403)
    expect((await put(999_999, { title: 'Nothing' })).status).toBe(404)
    // A matched book's details differ from the library's own row, which is what the list shows:
    // sending back either one changes nothing, so a member may still switch it.
    const workId = works['Quiet Harbor']
    await recordProvider('work', workId, 'catalogue', 'title', 'Quiet Harbour ')
    await recordProvider('work', workId, 'catalogue', 'description', ' A still place. \n')
    await recordProvider('work', workId, 'catalogue', 'publishedDate', '2001-02-03')
    const matched = await one('Quiet Harbor')
    expect((await put(book.id, { ...matched, monitored: false }, member)).status).toBe(202)
    fresh()
    const listed = (await get('/api/v1/book')).body.find((b: { id: number }) => b.id === book.id)
    expect((await put(book.id, { ...listed, monitored: true }, member)).status).toBe(202)
  })
})

describe('an indexer manager keeping indexers in step', () => {
  const indexer = (name: string, id: number, fields: Record<string, unknown> = {}) => ({
    id: 0,
    name: `${name} (Manager)`,
    enableRss: true,
    enableAutomaticSearch: true,
    enableInteractiveSearch: true,
    priority: 20,
    implementation: 'Torznab',
    configContract: 'TorznabSettings',
    tags: [],
    fields: Object.entries({ baseUrl: `http://manager.example:9696/${id}/`, apiPath: '/api', apiKey: 'manager-secret', categories: [7000, 7020, 3030], minimumSeeders: 2, 'seedCriteria.seedRatio': null, 'seedCriteria.seedTime': null, ...fields }).map(([name, value]) => ({ name, value }))
  })
  const send = (method: 'post' | 'put' | 'delete', url: string, body?: unknown) => request(app)[method](`${BASE}${url}`).set('X-Api-Key', adminKey).send(body as object)

  it('offers both kinds, checks a test indexer, and adds, updates and removes one', async () => {
    const schema = await get('/api/v1/indexer/schema')
    expect(schema.body.map((s: { implementation: string }) => s.implementation)).toEqual(['Newznab', 'Torznab'])
    for (const s of schema.body) expect(s.fields.map((f: { name: string }) => f.name)).toEqual(expect.arrayContaining(['baseUrl', 'apiPath', 'apiKey', 'categories']))
    expect((await send('post', '/api/v1/indexer/test', { ...indexer('Test', 0), implementation: 'Newznab' })).status).toBe(200)
    expect((await send('post', '/api/v1/indexer/test', { ...indexer('Test', 0, { baseUrl: 'not an address' }) })).status).toBe(400)

    const made = await send('post', '/api/v1/indexer', indexer('Paperbacks', 7))
    expect(made.status).toBe(201)
    expect(made.body).toMatchObject({ id: expect.any(Number), name: 'Paperbacks (Manager)', implementation: 'Torznab', priority: 20, enableRss: true })
    const field = (body: { fields: { name: string; value: unknown }[] }, name: string) => body.fields.find((f) => f.name === name)?.value
    expect(field(made.body, 'baseUrl')).toBe('http://manager.example:9696/7/')
    expect(field(made.body, 'apiKey')).toBe('********')
    expect(field(made.body, 'categories')).toEqual([7000, 7020, 3030])
    expect(field(made.body, 'minimumSeeders')).toBe(2)
    const row = (await IndexerConnection.findOne({ where: { name: 'Paperbacks (Manager)' } }))!
    const settings = row.get('settings') as Record<string, string>
    expect(row.get()).toMatchObject({ pluginId: 'builtin.torznab', kinds: ['ebook', 'audiobook'], enabled: true })
    expect(settings).toMatchObject({ url: 'http://manager.example:9696/7', apiPath: '/api', ebookCategories: '7000,7020', audiobookCategories: '3030', comicCategories: '' })
    // Kept encrypted, like a key typed into the app.
    expect(settings.apiKey).not.toContain('manager-secret')
    expect(await decrypt(settings.apiKey)).toBe('manager-secret')
    expect((await get('/api/v1/indexer')).body).toHaveLength(1)
    expect((await get(`/api/v1/indexer/${made.body.id}`)).body.name).toBe('Paperbacks (Manager)')

    // An update that sends the hidden key back keeps the real one.
    const changed = await send('put', `/api/v1/indexer/${made.body.id}`, { ...made.body, priority: 5, enableRss: false })
    expect(changed.status).toBe(202)
    expect(changed.body).toMatchObject({ id: made.body.id, priority: 5, enableRss: false })
    await row.reload()
    expect(await decrypt((row.get('settings') as Record<string, string>).apiKey)).toBe('manager-secret')
    expect(row.get('rss')).toBe(false)

    expect((await send('delete', `/api/v1/indexer/${made.body.id}`)).status).toBe(200)
    expect(await IndexerConnection.count()).toBe(0)
    expect((await get(`/api/v1/indexer/${made.body.id}`)).status).toBe(404)
  })
})

describe('the switch in Admin', () => {
  it('turns this way in off', async () => {
    await request(app).put('/api/v2/admin/outside').set(admin.auth).send({ managers: false })
    expect((await get('/api/v1/system/status')).status).toBe(404)
    expect((await request(app).get(`${BASE}/audiobooks/api/v1/book`).set('X-Api-Key', adminKey)).status).toBe(404)
    await request(app).put('/api/v2/admin/outside').set(admin.auth).send({ managers: true })
    expect((await get('/api/v1/system/status')).status).toBe(200)
  })
})
