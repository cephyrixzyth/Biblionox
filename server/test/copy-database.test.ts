import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { hashPassword } from '../src/auth/index.js'
import { readDbConfig } from '../src/db/config.js'
import { copyDatabase, dropDangling } from '../src/db/copy.js'
import { createSequelize } from '../src/db/index.js'
import { migrateUp } from '../src/db/migrate.js'
import { addWork } from '../src/library/catalog.js'
import { recordProgress } from '../src/library/progress.js'
import { Edition, File, Holding, initModels, Library, ProgressEvent, Setting, User, Work } from '../src/model/index.js'
import { tempDir } from './helpers.js'

describe('DATABASE_URL', () => {
  it('reads a whole connection from one line', () => {
    expect(readDbConfig({ DATABASE_URL: 'postgres://books:s%40fe@db.example.com:6543/library?sslmode=require' })).toMatchObject({ // leak-scan:allow (a made-up address, not an email)
      dialect: 'postgres',
      host: 'db.example.com',
      port: 6543,
      database: 'library',
      username: 'books',
      password: 's@fe',
      ssl: true,
      sslVerify: false
    })
    expect(readDbConfig({ DATABASE_URL: 'mysql://u:p@h/x' })).toMatchObject({ dialect: 'mysql', port: 3306, ssl: false })
    expect(readDbConfig({ DATABASE_URL: 'sqlserver://u:p@h/x' }).dialect).toBe('mssql')
    expect(readDbConfig({ DATABASE_URL: 'sqlite:///data/biblionox.db' })).toMatchObject({ dialect: 'sqlite', storage: '/data/biblionox.db' })
    expect(() => readDbConfig({ DATABASE_URL: 'oracle://h/x' })).toThrow(/must start with/)
    expect(() => readDbConfig({ DATABASE_URL: 'not an address' })).toThrow(/DATABASE_URL/)
  })
})

describe('copying a library to another database', () => {
  it('brings everything over, and refuses a target that is in use', async () => {
    const dir = tempDir('copy')
    const fromFile = path.join(dir, 'from.db')
    const toFile = path.join(dir, 'to.db')

    // A small library in the first database.
    const first = createSequelize({ dialect: 'sqlite', storage: fromFile })
    initModels(first)
    await migrateUp(first)
    const user = await User.create({ username: 'mover', passwordHash: await hashPassword('a long password'), role: 'admin', kidsMode: false })
    const lib = await Library.create({ name: 'Books', type: 'books', folders: ['/books'], settings: { template: '{author}/{title}' } })
    const work = await addWork(first, {
      title: 'The Brass Horizon',
      contributors: [{ name: 'Ada Rowe', role: 'author' }],
      series: [{ name: 'Tides', position: '1' }],
      editions: [
        { format: 'ebook', holdings: [{ kind: 'local', libraryId: lib.get('id') as string, files: [{ path: '/books/brass.epub', size: 10 }] }] },
        { format: 'audiobook', holdings: [{ kind: 'local', libraryId: lib.get('id') as string, files: [{ path: '/books/brass.m4b', size: 20 }] }] }
      ]
    })
    const editions = await Edition.findAll({ where: { workId: work.get('id') }, order: [['format', 'ASC']] })
    // One edition points at another: the copy has to cope with a table that refers to itself.
    await editions[0].update({ linkedEditionId: editions[1].get('id') })
    const holding = (await Holding.findOne({ where: { editionId: editions[0].get('id') } }))!
    await recordProgress({ userId: user.get('id') as string, holdingId: holding.get('id') as string, fraction: 0.42, device: 'test' })
    await Setting.upsert({ key: 'inbox.folder', value: '/inbox' })
    const counts = { works: await Work.count(), files: await File.count(), events: await ProgressEvent.count() }
    await first.close()

    const source = createSequelize({ dialect: 'sqlite', storage: fromFile })
    const target = createSequelize({ dialect: 'sqlite', storage: toFile })
    initModels(target)
    const report = await copyDatabase(source, target, { pageSize: 1 })
    expect(report.rows).toBeGreaterThan(10)

    expect(await Work.count()).toBe(counts.works)
    expect(await File.count()).toBe(counts.files)
    expect(await ProgressEvent.count()).toBe(counts.events)
    const moved = (await User.findOne({ where: { username: 'mover' } }))!
    expect(moved.get('id')).toBe(user.get('id'))
    expect(moved.get('kidsMode')).toBe(false)
    expect(new Date(moved.get('createdAt') as Date).getTime()).toBe(new Date(user.get('createdAt') as Date).getTime())
    expect((await Library.findOne())!.get('settings')).toEqual({ template: '{author}/{title}' })
    expect((await Edition.findByPk(editions[0].get('id') as string))!.get('linkedEditionId')).toBe(editions[1].get('id'))
    expect((await Setting.findByPk('inbox.folder'))!.get('value')).toBe('/inbox')

    // A second copy into the same place would mix two libraries.
    await expect(copyDatabase(source, target)).rejects.toThrow(/already has accounts/)
    await source.close()
    await target.close()
  })
})

it('makes a copy whole again when it was read while the library changed', async () => {
  const db = createSequelize({ dialect: 'sqlite', storage: path.join(tempDir('dangling'), 'x.db') })
  await db.query('PRAGMA foreign_keys = OFF')
  await db.query('CREATE TABLE books (id TEXT PRIMARY KEY)')
  await db.query('CREATE TABLE copies (id TEXT PRIMARY KEY, bookId TEXT NOT NULL REFERENCES books (id), lentTo TEXT REFERENCES people (id))')
  await db.query('CREATE TABLE people (id TEXT PRIMARY KEY)')
  await db.query('CREATE TABLE notes (id TEXT PRIMARY KEY, copyId TEXT NOT NULL REFERENCES copies (id))')
  await db.query("INSERT INTO books VALUES ('b1')")
  await db.query("INSERT INTO copies VALUES ('c1', 'b1', 'gone'), ('c2', 'gone', NULL)")
  await db.query("INSERT INTO notes VALUES ('n1', 'c1'), ('n2', 'c2')")
  expect(await dropDangling(db)).toBe(3)
  expect((await db.query('SELECT id, lentTo FROM copies'))[0]).toEqual([{ id: 'c1', lentTo: null }])
  expect((await db.query('SELECT id FROM notes'))[0]).toEqual([{ id: 'n1' }])
  await db.close()
})
