import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { checkListedFiles, fingerprintOf } from '../src/library/moved.js'
import { scanLibrary } from '../src/library/scan.js'
import { ActivityEvent, Edition, File, Holding, Library, ProgressEvent, User, Work } from '../src/model/index.js'
import { PeriodicalIssue } from '../src/model/periodicals.js'
import { makeEpub } from './helpers/epub.js'
import { freshDatabase } from './helpers.js'

const sequelize = await freshDatabase()
let dir: string
let libraryId: string
const at = (...parts: string[]) => path.join(dir, ...parts)
const put = (file: string, data: Uint8Array | string) => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, data)
}
const move = (from: string, to: string) => {
  mkdirSync(path.dirname(to), { recursive: true })
  renameSync(from, to)
}
const scan = (id = libraryId) => scanLibrary(sequelize, id)
const fileAt = (p: string) => File.findOne({ where: { path: p } })

beforeEach(async () => {
  await Work.destroy({ where: {} })
  await Library.destroy({ where: {} })
  await ActivityEvent.destroy({ where: {} })
  dir = mkdtempSync(path.join(tmpdir(), 'moved-'))
  libraryId = (await Library.create({ name: 'Books', type: 'books', folders: [dir] })).get('id') as string
})
afterAll(() => sequelize.close())

describe('files moved or renamed on disk', () => {
  it('keeps the book, its place and its copy when a file is renamed into another folder', async () => {
    put(at('Harbor Lights.epub'), makeEpub('Harbor Lights'))
    put(at('Paper Moon.epub'), makeEpub('Paper Moon'))
    await scan()
    const before = (await fileAt(at('Harbor Lights.epub')))!
    const user = await User.create({ username: `reader-${Date.now()}`, role: 'user' })
    await ProgressEvent.create({ userId: user.get('id'), holdingId: before.get('holdingId'), fraction: 0.4 })
    move(at('Harbor Lights.epub'), at('Ada Example', 'Harbor.epub'))
    expect(await scan()).toMatchObject({ added: 0, moved: 1, missing: 0, known: 2 })
    const after = (await fileAt(at('Ada Example', 'Harbor.epub')))!
    expect(after.get('id')).toBe(before.get('id'))
    expect((await Holding.findByPk(after.get('holdingId') as string))!.get('folder')).toBe(at('Ada Example'))
    expect(await Work.count()).toBe(2)
    expect(await ProgressEvent.count({ where: { holdingId: after.get('holdingId') } })).toBe(1)
    expect((await ActivityEvent.findOne())!.get('summary')).toBe('Harbor Lights.epub → Harbor.epub')
    expect(await scan()).toMatchObject({ added: 0, moved: 0, missing: 0 })
  })

  it('follows a whole audiobook folder, tracks and all', async () => {
    for (const n of [1, 2, 3]) put(at('Old', `0${n}.mp3`), Buffer.alloc(200_000, n))
    await scan()
    const ids = (await File.findAll({ order: [['trackIndex', 'ASC']] })).map((f) => f.get('id'))
    move(at('Old'), at('Ada Example', 'New'))
    expect(await scan()).toMatchObject({ added: 0, moved: 3, filesAdded: 0, missing: 0 })
    expect((await File.findAll({ order: [['trackIndex', 'ASC']] })).map((f) => f.get('id'))).toEqual(ids)
    expect((await Holding.findOne())!.get('folder')).toBe(at('Ada Example', 'New'))
  })

  it('moves the book to the library whose folder it was moved into', async () => {
    const other = mkdtempSync(path.join(tmpdir(), 'moved-other-'))
    const otherId = (await Library.create({ name: 'Other', type: 'books', folders: [other] })).get('id') as string
    put(at('One.epub'), makeEpub('One'))
    put(at('Two.epub'), makeEpub('Two'))
    await scan()
    move(at('One.epub'), path.join(other, 'One.epub'))
    expect(await scan(otherId)).toMatchObject({ added: 0, moved: 1 })
    expect(await Holding.count({ where: { libraryId: otherId } })).toBe(1)
    expect(await scan()).toMatchObject({ added: 0, missing: 0 })
  })

  it('does nothing when it is not one to one', async () => {
    const same = makeEpub('Twice')
    put(at('Twice.epub'), same)
    put(at('Stays.epub'), makeEpub('Stays'))
    await scan()
    // One gone, two new ones alike.
    copyFileSync(at('Twice.epub'), at('A.epub'))
    move(at('Twice.epub'), at('B.epub'))
    expect(await scan()).toMatchObject({ moved: 0, missing: 1 })
  })

  it('leaves a copy alone while the original is still there', async () => {
    put(at('Here.epub'), makeEpub('Here'))
    await scan()
    copyFileSync(at('Here.epub'), at('Copy.epub'))
    expect(await scan()).toMatchObject({ moved: 0, added: 1, missing: 0 })
    expect(await fileAt(at('Here.epub'))).toBeTruthy()
  })

  it('never acts when the other library folder is missing, empty, or lost nearly everything', async () => {
    const drive = mkdtempSync(path.join(tmpdir(), 'moved-drive-'))
    const driveId = (await Library.create({ name: 'Drive', type: 'books', folders: [drive] })).get('id') as string
    const books = ['a', 'b', 'c', 'd', 'e'].map((n) => ({ n, data: makeEpub(`Drive ${n}`) }))
    for (const b of books) put(path.join(drive, 'share', `${b.n}.epub`), b.data)
    await scan(driveId)
    put(at('a copy.epub'), books[0].data)
    // The share inside the folder is gone, though the folder itself still holds something.
    writeFileSync(path.join(drive, 'readme.txt'), 'x')
    renameSync(path.join(drive, 'share'), `${drive}-away`)
    mkdirSync(path.join(drive, 'share'))
    expect(await scan()).toMatchObject({ moved: 0 })
    // Then the folder is empty, then not there at all.
    for (const empty of [true, false]) {
      rmSync(drive, { recursive: true, force: true })
      if (empty) mkdirSync(drive)
      put(at(`b copy ${empty}.epub`), books[empty ? 1 : 2].data)
      expect(await scan()).toMatchObject({ moved: 0 })
    }
    expect(await File.count({ include: [{ model: Holding, as: 'holding', where: { libraryId: driveId } }] })).toBe(5)
  })

  it('follows books when the library is pointed at another folder', async () => {
    put(at('One.epub'), makeEpub('One'))
    await scan()
    const next = `${dir}-next`
    renameSync(dir, next)
    await Library.update({ folders: [next] }, { where: { id: libraryId } })
    expect(await scan()).toMatchObject({ moved: 1, added: 0, missing: 0 })
  })

  it('fills in the marks of files already listed a few at a time, and again after a change', async () => {
    for (const n of [1, 2, 3]) put(at(`Book ${n}.epub`), makeEpub(`Book ${n}`))
    await scan()
    await File.update({ fingerprint: null, fingerprintMtime: null }, { where: {} })
    await checkListedFiles(libraryId, [dir], undefined, 2)
    expect((await File.findAll()).filter((f) => f.get('fingerprint'))).toHaveLength(2)
    await checkListedFiles(libraryId, [dir], undefined, 2)
    expect((await File.findAll()).filter((f) => f.get('fingerprint'))).toHaveLength(3)
    writeFileSync(at('Book 1.epub'), makeEpub('Book 1', ['Other text.']))
    await scan()
    expect((await fileAt(at('Book 1.epub')))!.get('fingerprint')).toBe((await fingerprintOf(at('Book 1.epub')))!.fingerprint)
  })

  it('takes size and both ends of a file into its mark, and none for an empty one', async () => {
    const big = Buffer.alloc(300_000, 1)
    put(at('1'), big)
    const first = await fingerprintOf(at('1'))
    big[299_999] = 2
    put(at('2'), big)
    put(at('3'), Buffer.alloc(300_001, 1))
    put(at('4'), '')
    const others = await Promise.all(['2', '3'].map((n) => fingerprintOf(at(n))))
    expect(new Set([first, ...others].map((p) => p!.fingerprint)).size).toBe(3)
    expect(first!.fingerprint.length).toBeLessThanOrEqual(64)
    expect(await fingerprintOf(at('4'))).toBeNull()
    expect(await fingerprintOf(at('nothing'))).toBeNull()
  })

  it('takes a magazine put under another date as another issue', async () => {
    const id = (await Library.create({ name: 'Magazines', type: 'periodicals', folders: [at('mags')] })).get('id') as string
    put(at('mags', 'Tide', '2024-01-01.pdf'), '%PDF-1.4 one')
    put(at('mags', 'Tide', '2024-02-01.pdf'), '%PDF-1.4 two')
    await scan(id)
    move(at('mags', 'Tide', '2024-01-01.pdf'), at('mags', 'Tide', 'Early', '2024-01-01.pdf'))
    expect(await scan(id)).toMatchObject({ moved: 1, added: 0 })
    move(at('mags', 'Tide', '2024-02-01.pdf'), at('mags', 'Tide', '2024-03-01.pdf'))
    expect(await scan(id)).toMatchObject({ moved: 0, added: 1 })
    expect(await PeriodicalIssue.count()).toBe(3)
    expect(await Edition.count()).toBe(3)
  })
})
