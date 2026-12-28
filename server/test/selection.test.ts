import { existsSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { effectiveBook } from '../src/library/book-metadata.js'
import { addWork } from '../src/library/catalog.js'
import { scanLibrary } from '../src/library/scan.js'
import { workTags } from '../src/library/tags.js'
import { File, Library, LibraryExclusion, ReadingShelf, ReadingShelfItem, Work, WorkSeries, WorkUserState } from '../src/model/index.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'
import { makeEpub } from './helpers/epub.js'

let sequelize: Awaited<ReturnType<typeof freshDatabase>>
let app: ReturnType<typeof createApp>
let admin: Awaited<ReturnType<typeof userWithToken>>
let reader: Awaited<ReturnType<typeof userWithToken>>
let libraryId = ''
let otherId = ''
const dir = tempDir('selection')
const ids: string[] = []
let hidden = ''

const book = async (title: string, lib: string, file?: string) =>
  (
    await addWork(sequelize, {
      title,
      editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId: lib, files: file ? [{ path: file }] : [] }] }]
    })
  ).get('id') as string

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize)
  admin = await userWithToken('admin')
  reader = await userWithToken('reader', 'user')
  libraryId = (await Library.create({ name: 'Books', type: 'books', folders: [dir] })).get('id') as string
  otherId = (await Library.create({ name: 'Other', type: 'books', folders: [] })).get('id') as string
  for (const title of ['Alpha', 'Beta', 'Gamma']) ids.push(await book(title, libraryId))
  hidden = await book('Hidden', otherId)
  await reader.user.update({ allLibraries: false })
  const { UserLibraryGrant } = await import('../src/model/index.js')
  await UserLibraryGrant.create({ userId: reader.id, libraryId })
})
afterAll(() => sequelize.close())

const mine = (who: { auth: object }, body: object) => request(app).post('/api/v2/selection/mine').set(who.auth).send(body)
const books = (who: { auth: object }, body: object) => request(app).post('/api/v2/selection/books').set(who.auth).send(body)

describe('acting on many books', () => {
  it('lists every id the filters match, only of books the person may see', async () => {
    const res = await request(app).get('/api/v2/work-ids').set(reader.auth)
    expect(res.body).toMatchObject({ total: 3, ids })
    expect((await request(app).get('/api/v2/work-ids')).status).toBe(401)
  })

  it('sets a reading status, reporting the books it could not', async () => {
    const res = await mine(reader, { action: 'status', status: 'want', workIds: [ids[0], hidden] })
    expect(res.body.results).toEqual([
      { workId: ids[0], title: 'Alpha', ok: true },
      { workId: hidden, ok: false, error: 'not-found' }
    ])
    expect(await WorkUserState.count({ where: { userId: reader.id, status: 'want' } })).toBe(1)
    expect((await mine(reader, { action: 'status', status: 'nonsense', workIds: ids })).status).toBe(400)
    expect((await mine(reader, { action: 'status', status: 'want', workIds: [] })).status).toBe(400)
  })

  it("adds to and takes off the person's own manual shelf only", async () => {
    const shelf = (await ReadingShelf.create({ userId: reader.id, name: 'Mine', kind: 'manual' })).get('id') as string
    await mine(reader, { action: 'shelf-add', shelfId: shelf, workIds: ids })
    await mine(reader, { action: 'shelf-add', shelfId: shelf, workIds: ids })
    expect(await ReadingShelfItem.count({ where: { shelfId: shelf } })).toBe(3)
    await mine(reader, { action: 'shelf-remove', shelfId: shelf, workIds: [ids[1]] })
    expect(await ReadingShelfItem.count({ where: { shelfId: shelf } })).toBe(2)
    expect((await mine(admin, { action: 'shelf-add', shelfId: shelf, workIds: ids })).status).toBe(404)
  })

  it('keeps shared changes for admins', async () => {
    expect((await books(reader, { action: 'remove', workIds: ids })).status).toBe(403)
    await admin.user.update({ kidsMode: true })
    expect((await books(admin, { action: 'remove', workIds: ids })).status).toBe(403)
    await admin.user.update({ kidsMode: false })
    expect(await Work.count()).toBe(4)
  })

  it('adds and removes tags and genres', async () => {
    await books(admin, { action: 'tags-add', names: ['Space  Opera'], workIds: [ids[0], ids[1]] })
    await books(admin, { action: 'tags-remove', names: ['space opera'], workIds: [ids[1]] })
    expect(await workTags(ids[0])).toEqual(['space opera'])
    expect(await workTags(ids[1])).toEqual([])
    await books(admin, { action: 'genres-add', names: ['Fantasy', 'Mystery'], workIds: [ids[0]] })
    await books(admin, { action: 'genres-add', names: ['fantasy'], workIds: [ids[0]] })
    expect((await effectiveBook(ids[0], [])).genres).toEqual(['Fantasy', 'Mystery'])
    await books(admin, { action: 'genres-remove', names: ['FANTASY', 'mystery'], workIds: [ids[0]] })
    expect((await effectiveBook(ids[0], [])).genres).toEqual([])
    expect((await books(admin, { action: 'tags-add', names: [], workIds: ids })).status).toBe(400)
  })

  it('numbers a series in the order the books were chosen, replacing the old one', async () => {
    await books(admin, { action: 'series', name: 'Old', workIds: [ids[0]] })
    const res = await books(admin, { action: 'series', name: 'Saga', start: 2, workIds: [ids[2], ids[0]] })
    expect(res.body.results.every((r: { ok: boolean }) => r.ok)).toBe(true)
    const links = await WorkSeries.findAll({ order: [['position', 'ASC']] })
    expect(links.map((l) => [l.get('workId'), l.get('position')])).toEqual([
      [ids[2], '2'],
      [ids[0], '3']
    ])
    expect((await books(admin, { action: 'series', name: ' ', workIds: ids })).status).toBe(400)
  })

  it('removes books from the library, keeps their files and stops scans bringing them back', async () => {
    const file = path.join(dir, 'kept.epub')
    writeFileSync(file, makeEpub('Kept Book'))
    await scanLibrary(sequelize, libraryId)
    const found = (await Work.findOne({ where: { title: 'Kept Book' } }))!.get('id') as string
    const res = await books(admin, { action: 'remove', workIds: [found] })
    expect(res.body.results).toEqual([{ workId: found, title: 'Kept Book', ok: true }])
    expect(existsSync(file)).toBe(true)
    expect(await Work.findByPk(found)).toBeNull()
    expect(await File.count()).toBe(0)
    expect((await LibraryExclusion.findOne())!.get('reason')).toBe('removed')
    await scanLibrary(sequelize, libraryId)
    expect(await Work.count({ where: { title: 'Kept Book' } })).toBe(0)
  })
})
