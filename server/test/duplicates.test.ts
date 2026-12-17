import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { emptyOldTrash, findDuplicates, isbnKey, personKey, titleKey, TRASH_FOLDER, WORK_TABLES } from '../src/housekeeping/duplicates.js'
import { addWork } from '../src/library/catalog.js'
import { scanLibrary } from '../src/library/scan.js'
import {
  Edition,
  File,
  Holding,
  Library,
  LibraryExclusion,
  ProgressEvent,
  ReadingShelf,
  ReadingShelfItem,
  Work,
  WorkUserState
} from '../src/model/index.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let admin: Awaited<ReturnType<typeof userWithToken>>

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize, {})
  admin = await userWithToken('dupe-admin')
})
afterAll(() => sequelize.close())

const touch = (p: string, body: string | Buffer = 'x') => {
  mkdirSync(path.dirname(p), { recursive: true })
  writeFileSync(p, body)
}
const auth = () => admin.auth
const clear = async () => {
  await Work.destroy({ where: {} })
  await Library.destroy({ where: {} })
  await LibraryExclusion.destroy({ where: {} })
}
const copiesOf = async (workId: string) =>
  Holding.findAll({ include: [{ model: Edition, as: 'edition', where: { workId } }, { model: File, as: 'files' }] })

describe('comparing books', () => {
  it('ignores case, accents, articles, punctuation and edition labels', () => {
    expect(titleKey('The Brass Horizon (Unabridged)')).toBe(titleKey('brass horizon'))
    expect(titleKey('Café & Crumbs')).toBe(titleKey('Cafe and Crumbs'))
    expect(titleKey('Book 2')).not.toBe(titleKey('Book 3'))
    expect(personKey('Rowe, Ada')).toBe(personKey('Ada Rowe'))
    expect(isbnKey('0-306-40615-2')).toBe(isbnKey('978-0-306-40615-7'))
    expect(isbnKey('nonsense')).toBeNull()
  })

  it('moves every table that points at a book when merging', async () => {
    const qi = sequelize.getQueryInterface()
    const tables = ((await qi.showAllTables()) as string[]).filter((t) => t !== 'works')
    const withWork: string[] = []
    for (const t of tables) if ('workId' in (await qi.describeTable(t))) withWork.push(t)
    expect(withWork.sort()).toEqual([...WORK_TABLES].sort())
  })
})

describe('finding duplicates', () => {
  it('groups one title by one author across formats and copies, and nothing else', async () => {
    await clear()
    const dir = tempDir('dupes-find')
    touch(path.join(dir, 'Ada Rowe - The Brass Horizon.epub'), 'x'.repeat(200))
    touch(path.join(dir, 'old', 'Ada Rowe - Brass Horizon.epub'), 'x'.repeat(100))
    touch(path.join(dir, 'Ada Rowe', 'The Brass Horizon', '01.mp3'), 'a')
    touch(path.join(dir, 'Ada Rowe', 'The Brass Horizon', '02.mp3'), 'b')
    // Same title, someone else's book.
    touch(path.join(dir, 'Ben Hale - The Brass Horizon.epub'))
    touch(path.join(dir, 'Ada Rowe - Iron Tide.epub'))
    const lib = await Library.create({ name: 'Books', type: 'books', folders: [dir] })
    expect((await scanLibrary(sequelize, lib.get('id') as string)).added).toBe(5)

    const groups = await findDuplicates()
    expect(groups).toHaveLength(1)
    const [g] = groups
    expect(g.reason).toBe('same-title')
    expect(g.books).toHaveLength(3)
    expect(g.copies.map((c) => c.fileType).sort()).toEqual(['epub', 'epub', 'mp3'])
    // The smaller of the two EPUBs is the one suggested for removal; the audiobook stays.
    const small = g.copies.find((c) => c.fileType === 'epub' && c.size === 100)!
    expect(g.removeSuggested).toEqual([small.holdingId])
  })

  it('keeps books with different places in a series apart, and joins books with one ISBN', async () => {
    await clear()
    await addWork(sequelize, { title: 'Dawn', contributors: [{ name: 'Cy Moss', role: 'author' }], series: [{ name: 'Days', position: '1' }], editions: [{ format: 'ebook', holdings: [{ kind: 'local' }] }] })
    await addWork(sequelize, { title: 'Dawn', contributors: [{ name: 'Cy Moss', role: 'author' }], series: [{ name: 'Days', position: '2' }], editions: [{ format: 'ebook', holdings: [{ kind: 'local' }] }] })
    await addWork(sequelize, { title: 'Night Garden', editions: [{ format: 'ebook', isbn: '0-306-40615-2', holdings: [{ kind: 'local' }] }] })
    await addWork(sequelize, { title: 'The Night Garden: A Novel', editions: [{ format: 'audiobook', isbn: '9780306406157', holdings: [{ kind: 'local' }] }] })
    const groups = await findDuplicates()
    expect(groups).toHaveLength(1)
    expect(groups[0].reason).toBe('same-isbn')
    expect(groups[0].books.map((b) => b.title).sort()).toEqual(['Night Garden', 'The Night Garden: A Novel'])
  })

  it('leaves out groups marked as not duplicates', async () => {
    const [g] = await findDuplicates()
    await request(app).post('/api/v2/duplicates/ignore').set(auth()).send({ id: g.id }).expect(200)
    expect(await findDuplicates()).toHaveLength(0)
    const health = await request(app).get('/api/v2/health?kinds=duplicate').set(auth()).expect(200)
    expect(health.body.counts.duplicate).toBe(0)
  })
})

describe('merging', () => {
  it('merges books, keeps reading data, and hides a removed copy from scans', async () => {
    await clear()
    const dir = tempDir('dupes-merge')
    touch(path.join(dir, 'Ada Rowe - Brass Horizon.epub'), 'x'.repeat(200))
    touch(path.join(dir, 'old', 'Ada Rowe - Brass Horizon.epub'), 'x'.repeat(100))
    touch(path.join(dir, 'Ada Rowe', 'Brass Horizon', '01.mp3'), 'a')
    const lib = await Library.create({ name: 'Books', type: 'books', folders: [dir] })
    await scanLibrary(sequelize, lib.get('id') as string)
    const [g] = await findDuplicates()
    const extra = g.removeSuggested[0]
    const extraWork = g.copies.find((c) => c.holdingId === extra)!.workId
    const keep = g.books.find((b) => b.id !== extraWork)!.id

    // Someone read the copy that goes, rated it and shelved both books.
    await ProgressEvent.create({ userId: admin.id, holdingId: extra, fraction: 0.4, at: new Date() })
    await WorkUserState.create({ userId: admin.id, workId: extraWork, rating: 4, favourite: true })
    const shelf = await ReadingShelf.create({ userId: admin.id, name: 'Mine', kind: 'manual' })
    for (const b of g.books) await ReadingShelfItem.create({ shelfId: shelf.get('id'), workId: b.id })

    const res = await request(app)
      .post('/api/v2/duplicates/merge')
      .set(auth())
      .send({ keep, workIds: g.books.map((b) => b.id), removeHoldingIds: [extra] })
      .expect(200)
    expect(res.body.message).toMatch(/Merged 3 books into one, removed 1 copy/)

    expect(await Work.count()).toBe(1)
    const copies = await copiesOf(keep)
    expect(copies).toHaveLength(2)
    const epub = copies.find((h) => (h.get('edition') as Edition).get('format') === 'ebook')!
    expect(await ProgressEvent.count({ where: { holdingId: epub.get('id') } })).toBe(1)
    expect(await WorkUserState.findOne({ where: { workId: keep } })).toMatchObject({ rating: 4, favourite: true })
    expect(await ReadingShelfItem.count({ where: { shelfId: shelf.get('id') } })).toBe(1)

    // The file is still there, but the next scan doesn't bring it back.
    expect(existsSync(path.join(dir, 'old', 'Ada Rowe - Brass Horizon.epub'))).toBe(true)
    expect(await scanLibrary(sequelize, lib.get('id') as string)).toMatchObject({ added: 0 })
    expect(await findDuplicates()).toHaveLength(0)

    // Unhiding lets the scan add it again.
    const hidden = await request(app).get('/api/v2/duplicates/hidden').set(auth()).expect(200)
    expect(hidden.body.files).toHaveLength(1)
    await request(app).delete(`/api/v2/duplicates/hidden/${hidden.body.files[0].pathHash}`).set(auth()).expect(204)
    expect(await scanLibrary(sequelize, lib.get('id') as string)).toMatchObject({ added: 1 })
  })

  it('moves deleted copies to the trash folder, which empties after TRASH_DAYS', async () => {
    await clear()
    const dir = tempDir('dupes-trash')
    touch(path.join(dir, 'Ada Rowe', 'Iron Tide', '01.mp3'), 'aaaa')
    touch(path.join(dir, 'Ada Rowe', 'Iron Tide', 'cover.jpg'), 'c')
    touch(path.join(dir, 'extra', 'Ada Rowe', 'Iron Tide', '01.mp3'), 'a')
    const lib = await Library.create({ name: 'Books', type: 'books', folders: [dir] })
    await scanLibrary(sequelize, lib.get('id') as string)
    const [g] = await findDuplicates()
    expect(g.removeSuggested).toHaveLength(1)
    await request(app)
      .post('/api/v2/duplicates/merge')
      .set(auth())
      .send({ keep: g.keep, workIds: g.books.map((b) => b.id), removeHoldingIds: g.removeSuggested, deleteFiles: true })
      .expect(200)
    const gone = g.copies.find((c) => c.holdingId === g.removeSuggested[0])!
    expect(gone.size).toBe(1)
    expect(existsSync(path.join(dir, 'extra'))).toBe(false)
    expect(existsSync(path.join(dir, 'Ada Rowe', 'Iron Tide', 'cover.jpg'))).toBe(true)
    const day = readdirSync(path.join(dir, TRASH_FOLDER))[0]
    expect(existsSync(path.join(dir, TRASH_FOLDER, day, 'extra', 'Ada Rowe', 'Iron Tide', '01.mp3'))).toBe(true)
    // The trash folder isn't scanned.
    expect(await scanLibrary(sequelize, lib.get('id') as string)).toMatchObject({ added: 0 })

    expect(await emptyOldTrash({ TRASH_DAYS: '30' }, new Date())).toBe(0)
    expect(await emptyOldTrash({ TRASH_DAYS: '0' }, new Date(Date.now() + 90 * 86_400_000))).toBe(0)
    expect(await emptyOldTrash({ TRASH_DAYS: '30' }, new Date(Date.now() + 31 * 86_400_000))).toBe(1)
    expect(existsSync(path.join(dir, TRASH_FOLDER))).toBe(false)
  })

  it('refuses to remove every copy or a copy of another book', async () => {
    const [w] = await Work.findAll()
    const holdings = (await copiesOf(w.get('id') as string)).map((h) => h.get('id') as string)
    const other = await addWork(sequelize, { title: 'Elsewhere', editions: [{ format: 'ebook', holdings: [{ kind: 'local' }] }] })
    const otherHolding = (await copiesOf(other.get('id') as string))[0].get('id') as string
    const all = await request(app).post('/api/v2/duplicates/merge').set(auth()).send({ keep: w.get('id'), removeHoldingIds: holdings }).expect(400)
    expect(all.body.error).toMatch(/at least one/)
    await request(app).post('/api/v2/duplicates/merge').set(auth()).send({ keep: w.get('id'), removeHoldingIds: [otherHolding] }).expect(400)
    const user = await userWithToken('dupe-reader', 'user')
    await request(app).get('/api/v2/duplicates').set(user.auth).expect(403)
  })
})
