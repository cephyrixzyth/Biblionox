import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { unzipSync, zipSync } from 'fflate'
import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { packMatches, pickPackFile, numberOfFile } from '../src/acquisition/packs.js'
import { want, loadWork } from '../src/acquisition/wanted.js'
import { createApp } from '../src/app.js'
import { buildComicInfo, parseComicInfo } from '../src/comics/comicinfo.js'
import { defineComicJobs } from '../src/comics/jobs.js'
import { JobQueue } from '../src/jobs/queue.js'
import { addWork } from '../src/library/catalog.js'
import { ComicChapter, File, Holding, Library, Series, Work, WorkSeries } from '../src/model/index.js'
import { BUILTIN_PLUGINS } from '../src/plugins/builtin/index.js'
import { PluginHost } from '../src/plugins/host.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

// A 1x1 PNG, the smallest real page image.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')
const DAY = 86_400_000

// ---- A stand-in extension host: the GraphQL subset the plugin uses, and its image routes ----

const USER = 'reader'
const PASS = 'open-sesame'
const host = {
  sources: [
    { id: '0', name: 'Local source', lang: 'localsourcelang', displayName: 'Local source', iconUrl: '/api/v1/extension/icon/local', isNsfw: false, supportsLatest: false },
    { id: '9001', name: 'Test Catalogue', lang: 'en', displayName: 'Test Catalogue (EN)', iconUrl: '/api/v1/extension/icon/test', isNsfw: false, supportsLatest: true },
    { id: '9002', name: 'Late Night', lang: 'en', displayName: 'Late Night', iconUrl: '', isNsfw: true, supportsLatest: false }
  ],
  manga: [
    {
      id: 1,
      title: 'The Lighthouse Keeper',
      thumbnailUrl: '/api/v1/manga/1/thumbnail',
      author: 'Ada Brook',
      artist: 'Ivo Lind, Ada Brook',
      description: 'A keeper and a storm.',
      genre: ['Drama', 'Sea'],
      status: 'ONGOING',
      realUrl: 'https://example.com/series/lighthouse'
    },
    { id: 2, title: 'Paper Moons', thumbnailUrl: null, author: 'Lio Park', artist: null, description: null, genre: [], status: 'COMPLETED', realUrl: null }
  ],
  chapters: [
    { id: 11, name: 'Chapter 1', chapterNumber: 1, scanlator: 'Group A', uploadDate: String(Date.now() - 20 * DAY), realUrl: 'https://example.com/c/11', pageCount: -1 },
    { id: 12, name: 'Chapter 2', chapterNumber: 2, scanlator: 'Group A', uploadDate: String(Date.now() - 13 * DAY), realUrl: null, pageCount: -1 },
    { id: 13, name: 'Ch. 2 - The Lamp', chapterNumber: 2, scanlator: 'Group B', uploadDate: String(Date.now() - 12 * DAY), realUrl: null, pageCount: -1 }
  ],
  extensions: [
    { pkgName: 'example.extension.test', name: 'Test', lang: 'en', versionName: '1.4.2', isInstalled: true, hasUpdate: false, isObsolete: false, isNsfw: false, iconUrl: '/api/v1/extension/icon/test' },
    { pkgName: 'example.extension.other', name: 'Other', lang: 'fr', versionName: '1.0.0', isInstalled: false, hasUpdate: false, isObsolete: false, isNsfw: false, iconUrl: '' }
  ],
  calls: [] as string[]
}

function send(res: ServerResponse, status: number, body: unknown, type = 'application/json') {
  res.writeHead(status, { 'Content-Type': type })
  res.end(type === 'application/json' ? JSON.stringify(body) : body)
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  if (req.headers.authorization !== `Basic ${Buffer.from(`${USER}:${PASS}`).toString('base64')}`) return send(res, 401, { error: 'Unauthorized' })
  const url = new URL(req.url ?? '/', 'http://x')
  if (req.method === 'GET' && /^\/api\/v1\/(manga\/\d+\/(thumbnail|chapter\/\d+\/page\/\d+)|extension\/icon\/\w+)$/.test(url.pathname)) return send(res, 200, PNG, 'image/png')
  if (req.method !== 'POST' || url.pathname !== '/api/graphql') return send(res, 404, { error: 'no route' })
  let raw = ''
  for await (const chunk of req) raw += chunk
  const { query, variables } = JSON.parse(raw) as { query: string; variables: Record<string, any> } // eslint-disable-line @typescript-eslint/no-explicit-any
  const op = /(sources|fetchSourceManga|fetchManga|fetchChapters|fetchChapterPages|fetchExtensions|updateExtension)/.exec(query)?.[1] ?? 'unknown'
  host.calls.push(op)
  const data = (d: unknown) => send(res, 200, { data: d })
  switch (op) {
    case 'sources':
      return data({ sources: { nodes: host.sources } })
    case 'fetchSourceManga': {
      const { source, type, page, query: q } = variables.input
      if (source === '9002' || source === '0') return data({ fetchSourceManga: { hasNextPage: false, mangas: [] } })
      const list = type === 'SEARCH' ? host.manga.filter((m) => m.title.toLowerCase().includes(String(q).toLowerCase())) : host.manga
      return data({ fetchSourceManga: { hasNextPage: page === 1 && type === 'POPULAR', mangas: page === 1 ? list : [] } })
    }
    case 'fetchManga': {
      const m = host.manga.find((x) => x.id === variables.id)
      return m ? data({ fetchManga: { manga: m } }) : send(res, 200, { errors: [{ message: 'No manga found' }] })
    }
    case 'fetchChapters':
      return data({ fetchChapters: { chapters: variables.id === 1 ? host.chapters : [] } })
    case 'fetchChapterPages': {
      const ch = host.chapters.find((c) => c.id === variables.id)
      if (!ch) return send(res, 200, { errors: [{ message: 'No chapter found' }] })
      return data({ fetchChapterPages: { pages: [0, 1, 2].map((n) => `/api/v1/manga/1/chapter/${ch.id}/page/${n}`) } })
    }
    case 'fetchExtensions':
      return data({ fetchExtensions: { extensions: host.extensions } })
    case 'updateExtension': {
      const e = host.extensions.find((x) => x.pkgName === variables.input.id)
      if (!e) return send(res, 200, { errors: [{ message: 'No such extension' }] })
      if (variables.input.patch.install) e.isInstalled = true
      if (variables.input.patch.uninstall) e.isInstalled = false
      return data({ updateExtension: { extension: e } })
    }
  }
  send(res, 200, { errors: [{ message: `unknown operation in ${query.slice(0, 40)}` }] })
}

// ---- A source plugin dropped into the local plugins folder ----

const pluginFolder = tempDir('comic-plugins')
function writeLocalPlugin() {
  const dir = path.join(pluginFolder, 'local-test-source')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    path.join(dir, 'manifest.json'),
    JSON.stringify({ id: 'local.test-source', name: 'Test source', version: '0.1.0', sdk: 1, provides: ['source'], permissions: [], description: 'A source for tests.' })
  )
  writeFileSync(
    path.join(dir, 'index.js'),
    `const png = '${PNG.toString('base64')}'
export default {
  register(api) {
    api.register('source', {
      async catalogues() { return [{ id: 'shelf', name: 'Shelf', lang: 'en' }] },
      async browse(_s, q) { return { items: [{ key: 'walk', title: 'Night Walk', authors: ['June Ro'] }], hasMore: false } },
      async series(_s, _c, key) { return { key, title: 'Night Walk', authors: ['June Ro'], status: 'completed' } },
      async chapters() { return [{ key: 'w1', name: 'Part 1' }, { key: 'w2', name: 'Part 2' }] },
      async pages() { return [{ dataBase64: png, mime: 'image/png' }, { dataBase64: png, mime: 'image/png' }] },
      async test() { return { ok: true } }
    })
  }
}
`
  )
}

// ---- Setup ----

let server: Server
let base = ''
let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let admin: Awaited<ReturnType<typeof userWithToken>>
let member: Awaited<ReturnType<typeof userWithToken>>
let guest: Awaited<ReturnType<typeof userWithToken>>
const plugins = new PluginHost({ folder: pluginFolder, builtins: BUILTIN_PLUGINS, timeoutMs: 15_000 })
const queue = new JobQueue()
const mangaDir = tempDir('comic-manga')
const comicsDir = tempDir('comic-comics')
let sourceId = ''
let followId = ''

beforeAll(async () => {
  server = createServer((req, res) => void handle(req, res).catch((e) => (res.writeHead(500), res.end(String(e)))))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  writeLocalPlugin()
  sequelize = await freshDatabase()
  await plugins.discover()
  defineComicJobs(queue, sequelize, plugins, { reschedule: false })
  app = createApp(sequelize, { queue, plugins })
  admin = await userWithToken('comic-admin')
  member = await userWithToken('comic-member', 'user')
  guest = await userWithToken('comic-guest', 'guest')
  await Library.create({ name: 'Manga', type: 'manga', folders: [mangaDir] })
  await Library.create({ name: 'Comics', type: 'comics', folders: [comicsDir] })
})

afterAll(async () => {
  await plugins.close()
  await new Promise((r) => server.close(r))
  await sequelize.close()
})

const cbzEntries = (file: string) => unzipSync(readFileSync(file))

describe('extension host source', () => {
  it('adds a source connection, hides the password and tests it', async () => {
    const types = await request(app).get('/api/v2/comics/source-types').set(admin.auth).expect(200)
    expect(types.body.types.map((t: { pluginId: string }) => t.pluginId)).toEqual(expect.arrayContaining(['builtin.extension-host', 'local.test-source']))
    await request(app).post('/api/v2/comics/sources').set(member.auth).send({ pluginId: 'builtin.extension-host' }).expect(403)
    const created = await request(app)
      .post('/api/v2/comics/sources')
      .set(admin.auth)
      .send({ pluginId: 'builtin.extension-host', settings: { url: base, username: USER, password: PASS } })
      .expect(201)
    sourceId = created.body.id
    expect(created.body.name).toBe('Extension host')
    expect(created.body.settings.password).not.toBe(PASS)
    const test = await request(app).post(`/api/v2/comics/sources/${sourceId}/test`).set(admin.auth).expect(200)
    expect(test.body).toEqual({ ok: true, message: 'Connected. 3 catalogues available.' })
  })

  it('reports a wrong password as a failed test, and recovers', async () => {
    await request(app).put(`/api/v2/comics/sources/${sourceId}`).set(admin.auth).send({ settings: { url: base, username: USER, password: 'wrong' } }).expect(200)
    const bad = await request(app).post(`/api/v2/comics/sources/${sourceId}/test`).set(admin.auth).expect(200)
    expect(bad.body.ok).toBe(false)
    expect(bad.body.message).toMatch(/401/)
    await request(app).put(`/api/v2/comics/sources/${sourceId}`).set(admin.auth).send({ settings: { url: base, username: USER, password: PASS } }).expect(200)
    expect((await request(app).post(`/api/v2/comics/sources/${sourceId}/test`).set(admin.auth).expect(200)).body.ok).toBe(true)
  })

  it('lists catalogues without adult ones unless allowed', async () => {
    const list = await request(app).get(`/api/v2/comics/sources/${sourceId}/catalogues`).set(guest.auth).expect(200)
    expect(list.body.catalogues.map((c: { id: string }) => c.id)).toEqual(['0', '9001'])
    expect(list.body.catalogues[1]).toMatchObject({ name: 'Test Catalogue (EN)', lang: 'en', supportsLatest: true })
    await request(app).put(`/api/v2/comics/sources/${sourceId}`).set(admin.auth).send({ allowNsfw: true }).expect(200)
    expect((await request(app).get(`/api/v2/comics/sources/${sourceId}/catalogues`).set(guest.auth)).body.catalogues).toHaveLength(3)
    await request(app).put(`/api/v2/comics/sources/${sourceId}`).set(admin.auth).send({ allowNsfw: false }).expect(200)
    await request(app).get(`/api/v2/comics/sources/${sourceId}/browse?catalogue=9002`).set(guest.auth).expect(400)
  })

  it('browses, searches and serves covers through the server', async () => {
    const popular = await request(app).get(`/api/v2/comics/sources/${sourceId}/browse?catalogue=9001&mode=popular`).set(member.auth).expect(200)
    expect(popular.body.hasMore).toBe(true)
    const lighthouse = popular.body.items.find((i: { key: string }) => i.key === '1')
    expect(lighthouse).toMatchObject({ title: 'The Lighthouse Keeper', authors: ['Ada Brook'], artists: ['Ivo Lind', 'Ada Brook'], status: 'ongoing', followId: null })
    expect(lighthouse.coverUrl).toMatch(/^\/api\/v2\/comics\/covers\/[\w-]+$/)
    // The cover works without a sign-in (for <img>), and carries the host's sign-in itself.
    const cover = await request(app).get(lighthouse.coverUrl).expect(200)
    expect(cover.headers['content-type']).toBe('image/png')
    expect(Buffer.from(cover.body).equals(PNG)).toBe(true)
    await request(app).get('/api/v2/comics/covers/not-a-token').expect(404)
    const search = await request(app).get(`/api/v2/comics/sources/${sourceId}/browse?catalogue=9001&mode=search&q=paper`).set(member.auth).expect(200)
    expect(search.body.items.map((i: { title: string }) => i.title)).toEqual(['Paper Moons'])
    await request(app).get(`/api/v2/comics/sources/${sourceId}/browse?catalogue=9001&mode=search`).set(member.auth).expect(400)
  })

  it('shows a series with its chapters before following', async () => {
    const r = await request(app).get(`/api/v2/comics/sources/${sourceId}/series?catalogue=9001&key=1`).set(member.auth).expect(200)
    expect(r.body.series.description).toBe('A keeper and a storm.')
    expect(r.body.chapters.map((c: { numberText: string }) => c.numberText)).toEqual(['2', '2', '1'])
    expect(r.body.followId).toBeNull()
  })

  it('follows a series and files wanted chapters as CBZ with ComicInfo.xml, taking the preferred group', async () => {
    await request(app).post('/api/v2/comics/follows').set(guest.auth).send({ connectionId: sourceId, catalogueId: '9001', seriesKey: '1' }).expect(403)
    const r = await request(app)
      .post('/api/v2/comics/follows')
      .set(member.auth)
      .send({ connectionId: sourceId, catalogueId: '9001', seriesKey: '1', monitor: 'all', groups: { prefer: ['Group B'] } })
      .expect(201)
    followId = r.body.follow.id
    expect(r.body.follow).toMatchObject({ title: 'The Lighthouse Keeper', monitor: 'all', groups: { prefer: ['Group B'], block: [], patienceDays: 0 } })
    expect(r.body.follow.info).toMatchObject({ lang: 'en', catalogueName: 'Test Catalogue (EN)' })
    await queue.drain()

    const detail = await request(app).get(`/api/v2/comics/follows/${followId}`).set(member.auth).expect(200)
    const byKey = Object.fromEntries(detail.body.chapters.map((c: { key: string }) => [c.key, c]))
    expect(byKey['11'].status).toBe('downloaded')
    expect(byKey['13'].status).toBe('downloaded')
    expect(byKey['12']).toMatchObject({ status: 'skipped', reason: 'Already have this chapter from Group B' })
    expect(detail.body.follow.counts).toEqual({ downloaded: 2, skipped: 1 })

    const chapter = await ComicChapter.findOne({ where: { followId, chapterKey: '13' } })
    const file = await File.findOne({ where: { holdingId: chapter!.get('holdingId') } })
    const filePath = file!.get('path') as string
    expect(filePath).toBe(path.join(mangaDir, 'The Lighthouse Keeper', 'The Lighthouse Keeper - Ch. 002 [Group B].cbz'))
    const entries = cbzEntries(filePath)
    expect(Object.keys(entries).sort()).toEqual(['0001.png', '0002.png', '0003.png', 'ComicInfo.xml'])
    const info = parseComicInfo(Buffer.from(entries['ComicInfo.xml']).toString('utf8'))
    expect(info).toMatchObject({
      Title: 'Ch. 2 - The Lamp',
      Series: 'The Lighthouse Keeper',
      Number: '2',
      Writer: 'Ada Brook',
      Penciller: 'Ivo Lind, Ada Brook',
      Translator: 'Group B',
      PageCount: 3,
      LanguageISO: 'en',
      Manga: 'YesAndRightToLeft',
      Genre: 'Drama, Sea'
    })
    const work = await Work.findByPk(chapter!.get('workId') as string)
    expect(work!.get('title')).toBe('The Lighthouse Keeper Ch. 2')
    expect(work!.get('status')).toBe('available')
    const link = await WorkSeries.findOne({ where: { workId: work!.get('id') } })
    expect(link!.get('position')).toBe('2')
    expect((await Series.findByPk(link!.get('seriesId') as string))!.get('name')).toBe('The Lighthouse Keeper')
    const holding = await Holding.findByPk(chapter!.get('holdingId') as string)
    expect(holding!.get('kind')).toBe('local')
  })

  it('finds a new chapter on the next check and files it', async () => {
    host.chapters.push({ id: 14, name: 'Ch. 3: The Storm', chapterNumber: 3, scanlator: 'Group B', uploadDate: String(Date.now() - 60_000), realUrl: null, pageCount: 3 })
    const job = await request(app).post(`/api/v2/comics/follows/${followId}/check`).set(member.auth).expect(202)
    expect(job.body.jobId).toBeTruthy()
    await queue.drain()
    const row = await ComicChapter.findOne({ where: { followId, chapterKey: '14' } })
    expect(row!.get('status')).toBe('downloaded')
    expect(row!.get('numberText')).toBe('3')
    const list = await request(app).get('/api/v2/comics/follows').set(guest.auth).expect(200)
    const f = list.body.follows[0]
    expect(f.counts.downloaded).toBe(3)
    expect(f.lastFoundAt).toBeTruthy()
    expect(new Date(f.nextCheckAt).getTime()).toBeGreaterThan(Date.now())
    expect(f.info.coverUrl).toMatch(/^\/api\/v2\/comics\/covers\//)
  })

  it('puts the week’s chapters on the pull list', async () => {
    const r = await request(app).get('/api/v2/comics/pull-list').set(guest.auth).expect(200)
    expect(r.body.week).toMatch(/^\d{4}-W\d{2}$/)
    expect(r.body.chapters.map((c: { key: string }) => c.key)).toContain('14')
    expect(r.body.chapters.find((c: { key: string }) => c.key === '14').series).toBe('The Lighthouse Keeper')
    const old = await request(app).get(`/api/v2/comics/pull-list?week=${r.body.previous}`).set(guest.auth).expect(200)
    expect(old.body.chapters.map((c: { key: string }) => c.key)).not.toContain('14')
    await request(app).get('/api/v2/comics/pull-list?week=nope').set(guest.auth).expect(400)
  })

  it('lets members ignore chapters and download them by hand', async () => {
    const skipped = await ComicChapter.findOne({ where: { followId, chapterKey: '12' } })
    await request(app).post('/api/v2/comics/chapters/ignore').set(member.auth).send({ ids: [skipped!.get('id')] }).expect(200)
    expect((await skipped!.reload()).get('status')).toBe('ignored')
    await request(app).post('/api/v2/comics/chapters/unignore').set(member.auth).send({ ids: [skipped!.get('id')] }).expect(200)
    expect((await skipped!.reload()).get('status')).toBe('new')
    const q = await request(app).post('/api/v2/comics/chapters/download').set(member.auth).send({ ids: [skipped!.get('id')] }).expect(200)
    expect(q.body.queued).toEqual([skipped!.get('id')])
    await queue.drain()
    expect((await skipped!.reload()).get('status')).toBe('downloaded')
    await request(app).post('/api/v2/comics/chapters/download').set(member.auth).send({}).expect(400)
  })

  it('changes follow settings and checks the groups again', async () => {
    const r = await request(app).put(`/api/v2/comics/follows/${followId}`).set(member.auth).send({ monitor: 'none', groups: { block: ['Group A'], patienceDays: 5 } }).expect(200)
    expect(r.body.follow).toMatchObject({ monitor: 'none', groups: { prefer: [], block: ['Group A'], patienceDays: 5 } })
    await request(app).put(`/api/v2/comics/follows/${followId}`).set(member.auth).send({ monitor: 'sometimes' }).expect(400)
    await request(app).put(`/api/v2/comics/follows/${followId}`).set(member.auth).send({ groups: { patienceDays: 99 } }).expect(400)
  })

  it('keeps server-wide group preferences', async () => {
    await request(app).put('/api/v2/comics/groups').set(member.auth).send({ groups: { prefer: ['X'] } }).expect(403)
    const r = await request(app).put('/api/v2/comics/groups').set(admin.auth).send({ groups: { prefer: ['Group B', ' '], block: ['Spam Scans'] } }).expect(200)
    expect(r.body.groups).toEqual({ prefer: ['Group B'], block: ['Spam Scans'], patienceDays: 0 })
    expect((await request(app).get('/api/v2/comics/groups').set(guest.auth).expect(200)).body.groups.block).toEqual(['Spam Scans'])
  })

  it('lists, installs and removes extensions', async () => {
    await request(app).get(`/api/v2/comics/sources/${sourceId}/extensions`).set(member.auth).expect(403)
    const list = await request(app).get(`/api/v2/comics/sources/${sourceId}/extensions`).set(admin.auth).expect(200)
    expect(list.body.supported).toBe(true)
    expect(list.body.extensions.map((e: { id: string; installed: boolean }) => [e.id, e.installed])).toEqual([
      ['example.extension.test', true],
      ['example.extension.other', false]
    ])
    const inst = await request(app).post(`/api/v2/comics/sources/${sourceId}/extensions/example.extension.other`).set(admin.auth).send({ action: 'install' }).expect(200)
    expect(inst.body.extension).toMatchObject({ id: 'example.extension.other', installed: true })
    await request(app).post(`/api/v2/comics/sources/${sourceId}/extensions/example.extension.other`).set(admin.auth).send({ action: 'explode' }).expect(400)
    const un = await request(app).post(`/api/v2/comics/sources/${sourceId}/extensions/example.extension.other`).set(admin.auth).send({ action: 'uninstall' }).expect(200)
    expect(un.body.extension.installed).toBe(false)
  })
})

describe('source plugin from the local plugins folder', () => {
  let localId = ''
  it('loads, browses and downloads chapters it hands over as images', async () => {
    await plugins.enable('local.test-source', [])
    const created = await request(app).post('/api/v2/comics/sources').set(admin.auth).send({ pluginId: 'local.test-source', name: 'Shelf' }).expect(201)
    localId = created.body.id
    const ext = await request(app).get(`/api/v2/comics/sources/${localId}/extensions`).set(admin.auth).expect(200)
    expect(ext.body).toEqual({ supported: false, extensions: [] })
    const browse = await request(app).get(`/api/v2/comics/sources/${localId}/browse?catalogue=shelf`).set(member.auth).expect(200)
    expect(browse.body.items[0]).toMatchObject({ key: 'walk', title: 'Night Walk', coverUrl: null })
    // "Only new chapters": what is there today is recorded but not downloaded.
    const f = await request(app)
      .post('/api/v2/comics/follows')
      .set(member.auth)
      .send({ connectionId: localId, catalogueId: 'shelf', seriesKey: 'walk', monitor: 'new', libraryId: (await Library.findOne({ where: { type: 'comics' } }))!.get('id') })
      .expect(201)
    await queue.drain()
    const rows = await ComicChapter.findAll({ where: { followId: f.body.follow.id } })
    expect(rows.map((r) => r.get('status'))).toEqual(['new', 'new'])
    await request(app).post('/api/v2/comics/chapters/download').set(member.auth).send({ ids: rows.map((r) => r.get('id')) }).expect(200)
    await queue.drain()
    const done = await ComicChapter.findAll({ where: { followId: f.body.follow.id }, order: [['chapterKey', 'ASC']] })
    expect(done.map((r) => r.get('status'))).toEqual(['downloaded', 'downloaded'])
    const file = await File.findOne({ where: { holdingId: done[0].get('holdingId') } })
    expect(file!.get('path')).toBe(path.join(comicsDir, 'Night Walk', 'Night Walk - Ch. 001.cbz'))
    const info = parseComicInfo(Buffer.from(cbzEntries(file!.get('path') as string)['ComicInfo.xml']).toString('utf8'))
    expect(info).toMatchObject({ Series: 'Night Walk', Title: 'Part 1', PageCount: 2 })
    expect(info?.Manga).toBeUndefined()
  })

  it('rejects following in a library that is not for comics', async () => {
    const books = await Library.create({ name: 'Books', type: 'books', folders: [tempDir('comic-books')] })
    await request(app).post('/api/v2/comics/follows').set(member.auth).send({ connectionId: localId, catalogueId: 'shelf', seriesKey: 'other', libraryId: books.get('id') }).expect(400)
  })

  it('removes a source with its follows, keeping downloaded files', async () => {
    const before = await File.count()
    const r = await request(app).delete(`/api/v2/comics/sources/${localId}`).set(admin.auth).expect(200)
    expect(r.body.follows).toBe(1)
    expect(await File.count()).toBe(before)
  })
})

describe('story arcs', () => {
  it('previews a CBL using series and issue together and keeps the source order', async () => {
    const north = await addWork(sequelize, { title: 'North Half', series: [{ name: 'North', position: '0.5' }] })
    const south = await addWork(sequelize, { title: 'South Half', series: [{ name: 'South', position: '0.5' }] })
    const xml = '<ReadingList><Name>CBL crossover</Name><Books><Book Series="South" Number="0.5"><Database Name="comicvine" Issue="314"/></Book><Book Series="Missing" Number="Annual 1"/><Book Series="North" Number="0.5"/></Books></ReadingList>'
    const preview = await request(app).post('/api/v2/comics/arcs/cbl/preview').set(member.auth).send({ xml }).expect(200)
    expect(preview.body.name).toBe('CBL crossover')
    expect(preview.body.entries.map((entry: { candidates: { workId: string }[] }) => entry.candidates.map((hit) => hit.workId))).toEqual([[south.get('id')], [], [north.get('id')]])
    const selections = [south.get('id'), null, north.get('id')]
    const imported = await request(app).post('/api/v2/comics/arcs/cbl').set(member.auth).send({ xml, selections }).expect(201)
    expect(imported.body.works.map((work: { workId: string }) => work.workId)).toEqual([south.get('id'), north.get('id')])
    expect(imported.body.hasCblSource).toBe(true)
    await request(app).post('/api/v2/comics/arcs/cbl').set(member.auth).send({ xml, selections }).expect(200)
    const exported = await request(app).get(`/api/v2/comics/arcs/${imported.body.id}/cbl`).set(member.auth).expect(200)
    expect(exported.text.indexOf('Series="South"')).toBeLessThan(exported.text.indexOf('Series="North"'))
    const originalRoute = `/api/v2/comics/arcs/${imported.body.id}/cbl/source`
    const original = await request(app).get(originalRoute).set(member.auth).expect(200)
    expect(original.text).toBe(xml)
    await request(app).get(originalRoute).set(admin.auth).expect(404)
    await request(app).delete(`/api/v2/comics/arcs/${imported.body.id}`).set(member.auth).expect(200)
  })
  it('creates an arc, orders its issues and opens them', async () => {
    const issues = await Work.findAll({ where: { title: ['The Lighthouse Keeper Ch. 1', 'The Lighthouse Keeper Ch. 2'] }, order: [['title', 'ASC']] })
    // Chapter 2 came from two groups: both copies belong to one work.
    expect(issues).toHaveLength(2)
    const created = await request(app)
      .post('/api/v2/comics/arcs')
      .set(member.auth)
      .send({ name: 'The Long Night', description: 'Storm chapters', workIds: [issues[1].get('id'), issues[0].get('id')] })
      .expect(201)
    expect(created.body.works.map((w: { title: string }) => w.title)).toEqual(['The Lighthouse Keeper Ch. 2', 'The Lighthouse Keeper Ch. 1'])
    expect(created.body.works[0].holdingId).toBeTruthy()
    await request(app).post('/api/v2/comics/arcs').set(member.auth).send({ name: 'The Long Night' }).expect(400)
    const reordered = await request(app).put(`/api/v2/comics/arcs/${created.body.id}`).set(member.auth).send({ workIds: [issues[0].get('id'), issues[1].get('id')] }).expect(200)
    expect(reordered.body.works.map((w: { position: string }) => w.position)).toEqual(['1', '2'])
    await request(app).put(`/api/v2/comics/arcs/${created.body.id}`).set(member.auth).send({ workIds: ['00000000-0000-4000-8000-000000000000'] }).expect(400)
    const list = await request(app).get('/api/v2/comics/arcs').set(guest.auth).expect(200)
    expect(list.body.arcs).toEqual([{ id: created.body.id, name: 'The Long Night', description: 'Storm chapters', count: 2 }])
    const restricted = await userWithToken('restricted-arc-reader', 'user')
    await restricted.user.update({ allLibraries: false })
    // Every issue is hidden from them, so the arc is too, and they can't change it.
    await request(app).get(`/api/v2/comics/arcs/${created.body.id}`).set(restricted.auth).expect(400)
    await request(app).put(`/api/v2/comics/arcs/${created.body.id}`).set(restricted.auth).send({ workIds: [] }).expect(400)
    await request(app).delete(`/api/v2/comics/arcs/${created.body.id}`).set(restricted.auth).expect(400)
    expect((await request(app).get('/api/v2/comics/arcs').set(restricted.auth).expect(200)).body.arcs).toEqual([])
    await request(app).delete(`/api/v2/comics/arcs/${created.body.id}`).set(member.auth).expect(200)
    expect(await Work.count({ where: { id: issues.map((w) => w.get('id') as string) } })).toBe(2)
    await request(app).get(`/api/v2/comics/arcs/${created.body.id}`).set(guest.auth).expect(400)
  })
})

describe('comic packs', () => {
  it('matches every issue of a pack to wanted issues of the same series', async () => {
    const dir = tempDir('comic-pack')
    const issue = (n: number, tagged: boolean) => {
      const entries: Record<string, Uint8Array> = { '001.png': PNG }
      if (tagged) entries['ComicInfo.xml'] = new TextEncoder().encode(buildComicInfo({ Series: 'Tidewater', Number: String(n) }))
      const file = path.join(dir, tagged ? `tw-${n}.cbz` : `Tidewater ${String(n).padStart(3, '0')} (2021).cbz`)
      writeFileSync(file, zipSync(entries))
      return file
    }
    const files = [issue(1, false), issue(2, true), issue(3, false), issue(9, false)]
    expect(await Promise.all(files.map(numberOfFile))).toEqual([1, 2, 3, 9])
    expect(await pickPackFile(files, '2')).toBe(files[1])
    expect(await pickPackFile(files, '7')).toBeUndefined()

    const works = []
    for (const n of [1, 2, 3]) works.push(await addWork(sequelize, { title: `Tidewater #${n}`, series: [{ name: 'Tidewater', position: String(n) }] }))
    for (const w of works) await want({ workId: w.get('id') as string, format: 'comic' })
    const main = (await loadWork(works[1].get('id') as string))!
    const matches = await packMatches(main, files.filter((f) => f !== files[1]))
    expect(matches.map((m) => [path.basename(m.file), m.wanted.get('workId')])).toEqual([
      ['Tidewater 001 (2021).cbz', works[0].get('id')],
      ['Tidewater 003 (2021).cbz', works[2].get('id')]
    ])
  })
})
