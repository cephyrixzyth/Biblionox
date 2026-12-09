import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import sqlite3 from 'sqlite3'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Sequelize } from 'sequelize'
import { importCalibreLibrary, writeOpfForWork } from '../src/importers/calibre.js'
import { buildOpf, parseOpf } from '../src/importers/opf.js'
import { setOverride } from '../src/library/metadata.js'
import { Edition, File, Library, Work, WorkSeries } from '../src/model/index.js'
import { freshDatabase, tempDir } from './helpers.js'

let sequelize: Sequelize
beforeAll(async () => {
  sequelize = await freshDatabase()
})
afterAll(() => sequelize.close())

/** A tiny calibre library with the tables and columns the importer reads. */
async function makeCalibreLibrary(root: string) {
  const db = new sqlite3.Database(path.join(root, 'metadata.db'))
  const run = (sql: string, params: unknown[] = []) => new Promise<void>((ok, fail) => db.run(sql, params, (e) => (e ? fail(e) : ok())))
  for (const sql of [
    'CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT, sort TEXT, path TEXT, pubdate TEXT, series_index REAL, uuid TEXT, has_cover INTEGER)',
    'CREATE TABLE authors (id INTEGER PRIMARY KEY, name TEXT)',
    'CREATE TABLE books_authors_link (id INTEGER PRIMARY KEY, book INTEGER, author INTEGER)',
    'CREATE TABLE series (id INTEGER PRIMARY KEY, name TEXT)',
    'CREATE TABLE books_series_link (id INTEGER PRIMARY KEY, book INTEGER, series INTEGER)',
    'CREATE TABLE publishers (id INTEGER PRIMARY KEY, name TEXT)',
    'CREATE TABLE books_publishers_link (id INTEGER PRIMARY KEY, book INTEGER, publisher INTEGER)',
    'CREATE TABLE languages (id INTEGER PRIMARY KEY, lang_code TEXT)',
    'CREATE TABLE books_languages_link (id INTEGER PRIMARY KEY, book INTEGER, lang_code INTEGER, item_order INTEGER)',
    'CREATE TABLE tags (id INTEGER PRIMARY KEY, name TEXT)',
    'CREATE TABLE books_tags_link (id INTEGER PRIMARY KEY, book INTEGER, tag INTEGER)',
    'CREATE TABLE comments (id INTEGER PRIMARY KEY, book INTEGER, text TEXT)',
    'CREATE TABLE identifiers (id INTEGER PRIMARY KEY, book INTEGER, type TEXT, val TEXT)',
    'CREATE TABLE data (id INTEGER PRIMARY KEY, book INTEGER, format TEXT, name TEXT, uncompressed_size INTEGER)'
  ])
    await run(sql)
  await run(`INSERT INTO books VALUES (1, 'Tide Bells', 'Tide Bells', 'Mira Vale/Tide Bells (1)', '2021-05-01 00:00:00+00:00', 3, 'aaaaaaaa-0000-4000-8000-000000000001', 1)`)
  await run(`INSERT INTO books VALUES (2, 'Night Ferry', 'Night Ferry', 'Ode Brann/Night Ferry (2)', '0101-01-01 00:00:00+00:00', 1, 'aaaaaaaa-0000-4000-8000-000000000002', 0)`)
  await run(`INSERT INTO authors VALUES (1, 'Mira Vale'), (2, 'Ode Brann')`)
  await run(`INSERT INTO books_authors_link VALUES (1, 1, 1), (2, 2, 2)`)
  await run(`INSERT INTO series VALUES (1, 'Harbour')`)
  await run(`INSERT INTO books_series_link VALUES (1, 1, 1)`)
  await run(`INSERT INTO publishers VALUES (1, 'Sample House')`)
  await run(`INSERT INTO books_publishers_link VALUES (1, 1, 1)`)
  await run(`INSERT INTO languages VALUES (1, 'eng')`)
  await run(`INSERT INTO books_languages_link VALUES (1, 1, 1, 0)`)
  await run(`INSERT INTO tags VALUES (1, 'Sea'), (2, 'Bells')`)
  await run(`INSERT INTO books_tags_link VALUES (1, 1, 1), (2, 1, 2)`)
  await run(`INSERT INTO comments VALUES (1, 1, '<p>Waves &amp; bells.</p>')`)
  await run(`INSERT INTO identifiers VALUES (1, 1, 'isbn', '9780306406157'), (2, 1, 'goodreads', '123')`)
  await run(`INSERT INTO data VALUES (1, 1, 'EPUB', 'Tide Bells - Mira Vale', 9), (2, 1, 'PDF', 'Tide Bells - Mira Vale', 9), (3, 2, 'EPUB', 'Night Ferry - Ode Brann', 9), (4, 2, 'MOBI', 'missing', 1)`)
  await new Promise<void>((ok) => db.close(() => ok()))
  const put = (rel: string, body = 'x') => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
    writeFileSync(path.join(root, rel), body)
  }
  put('Mira Vale/Tide Bells (1)/Tide Bells - Mira Vale.epub')
  put('Mira Vale/Tide Bells (1)/Tide Bells - Mira Vale.pdf')
  put('Mira Vale/Tide Bells (1)/cover.jpg')
  put('Ode Brann/Night Ferry (2)/Night Ferry - Ode Brann.epub')
}

describe('OPF sidecars', () => {
  it('round-trips through build and parse', () => {
    const data = {
      title: 'A & B',
      authors: ['Mira Vale', 'Ode Brann'],
      subjects: ['Sea'],
      identifiers: { isbn: '9780306406157', goodreads: '9' },
      series: 'Harbour',
      seriesIndex: '2',
      description: '<p>Hi</p>',
      language: 'eng'
    }
    const parsed = parseOpf(buildOpf({ ...data, uuid: 'u-1' }))
    expect(parsed).toMatchObject({ ...data, identifiers: { uuid: 'u-1', isbn: '9780306406157', goodreads: '9' } })
  })

  it('reads EPUB 3 roles and collections', () => {
    const xml = `<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:identifier>urn:isbn:9780306406157</dc:identifier><dc:title>Tide</dc:title>
      <dc:creator id="c1">Mira Vale</dc:creator><meta refines="#c1" property="role">aut</meta>
      <dc:creator id="c2">Ilsa Pen</dc:creator><meta refines="#c2" property="role">ill</meta>
      <meta property="belongs-to-collection" id="s">Harbour</meta><meta refines="#s" property="group-position">4</meta>
    </metadata></package>`
    expect(parseOpf(xml)).toMatchObject({ title: 'Tide', authors: ['Mira Vale'], identifiers: { isbn: '9780306406157' }, series: 'Harbour', seriesIndex: '4' })
  })
})

describe('calibre import', () => {
  it('imports in place, once, and writes metadata.opf back', async () => {
    const root = tempDir('calibre')
    await makeCalibreLibrary(root)
    const lib = await Library.create({ name: 'Books', type: 'books', folders: [] })
    const report = await importCalibreLibrary(sequelize, root, lib.get('id') as string)
    expect(report).toMatchObject({ books: 2, created: 2, skipped: 0, missingFiles: 1 })
    expect((await lib.reload()).get('folders')).toEqual([path.resolve(root)])

    const tide = (await Work.findOne({ where: { title: 'Tide Bells' } }))!
    expect(tide.get('externalIds')).toMatchObject({ goodreads: '123', calibre: 'aaaaaaaa-0000-4000-8000-000000000001' })
    const edition = (await Edition.findOne({ where: { workId: tide.get('id') } }))!
    expect(edition.get('isbn')).toBe('9780306406157')
    expect(edition.get('releaseDate')).toBe('2021-05-01')
    expect((await WorkSeries.findOne({ where: { workId: tide.get('id') } }))!.get('position')).toBe('3')
    expect(await File.count()).toBe(4)
    const ferry = (await Edition.findOne({ include: [{ model: Work, as: 'work', where: { title: 'Night Ferry' } }] }))!
    expect(ferry.get('releaseDate')).toBeNull()

    expect(await importCalibreLibrary(sequelize, root, lib.get('id') as string)).toMatchObject({ created: 0, skipped: 2 })

    await setOverride('work', tide.get('id') as string, 'description', 'Edited in the app.')
    const written = await writeOpfForWork(tide.get('id') as string)
    expect(written).toEqual([path.join(root, 'Mira Vale', 'Tide Bells (1)', 'metadata.opf')])
    const back = parseOpf(readFileSync(written[0], 'utf8'))
    expect(back).toMatchObject({
      title: 'Tide Bells',
      authors: ['Mira Vale'],
      description: 'Edited in the app.',
      series: 'Harbour',
      seriesIndex: '3',
      subjects: ['Sea', 'Bells'],
      identifiers: { uuid: 'aaaaaaaa-0000-4000-8000-000000000001', isbn: '9780306406157', goodreads: '123' }
    })
  })

  it('falls back to metadata.opf folders when there is no metadata.db', async () => {
    const root = tempDir('calibre-opf')
    mkdirSync(path.join(root, 'Ode Brann', 'Lamps (5)'), { recursive: true })
    writeFileSync(path.join(root, 'Ode Brann', 'Lamps (5)', 'Lamps.epub'), 'x')
    writeFileSync(path.join(root, 'Ode Brann', 'Lamps (5)', 'metadata.opf'), buildOpf({ title: 'Lamps', authors: ['Ode Brann'], subjects: [], identifiers: {} }))
    const lib = await Library.create({ name: 'More', type: 'books', folders: [] })
    expect(await importCalibreLibrary(sequelize, root, lib.get('id') as string)).toMatchObject({ books: 1, created: 1 })
    expect(await importCalibreLibrary(sequelize, root, lib.get('id') as string)).toMatchObject({ created: 0, skipped: 1 })
  })
})
