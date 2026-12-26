import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { mergeWorks } from '../src/housekeeping/duplicates.js'
import { editBook } from '../src/library/book-metadata.js'
import { addWork } from '../src/library/catalog.js'
import { clearOverride, recordProvider } from '../src/library/metadata.js'
import { cleanRules } from '../src/library/work-filters.js'
import { addWorkTags } from '../src/library/tags.js'
import { Library, UserLibraryGrant, WorkGenre } from '../src/model/index.js'
import { migrator } from '../src/db/migrate.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Awaited<ReturnType<typeof freshDatabase>>
let app: ReturnType<typeof createApp>
let admin: Awaited<ReturnType<typeof userWithToken>>
let reader: Awaited<ReturnType<typeof userWithToken>>
const id: Record<string, string> = {}

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize)
  admin = await userWithToken('admin')
  reader = await userWithToken('reader', 'user')
  const mine = (await Library.create({ name: 'Books', type: 'books', folders: [] })).get('id') as string
  const other = (await Library.create({ name: 'Other', type: 'books', folders: [] })).get('id') as string
  const make = async (title: string, libraryId: string, publisher: string, releaseDate: string, language: string) => {
    const work = await addWork(sequelize, { title, language, editions: [{ format: 'ebook', publisher, releaseDate, holdings: [{ kind: 'local', libraryId, files: [] }] }] })
    id[title] = work.get('id') as string
  }
  await make('Old', mine, 'Lantern Press', '1969-03-01', 'en')
  await make('Mid', mine, 'Lantern Press', '1984', 'es')
  await make('New', mine, 'Tern Books', '2021-07-09', 'en')
  await make('Secret', other, 'Hidden House', '2001', 'fr')
  await recordProvider('work', id.Old, 'builtin.open-library', 'genres', ['Fantasy'])
  await recordProvider('work', id.Mid, 'builtin.open-library', 'genres', ['Mystery'])
  await recordProvider('work', id.Secret, 'builtin.open-library', 'genres', ['Horror'])
  await addWorkTags(id.New, ['signed'])
  await reader.user.update({ allLibraries: false })
  await UserLibraryGrant.create({ userId: reader.id, libraryId: mine })
})
afterAll(() => sequelize.close())

const titles = async (query: string, who = admin) =>
  (await request(app).get(`/api/v2/works?${query}`).set(who.auth)).body.works.map((w: { title: string }) => w.title).sort()

describe('library filters', () => {
  it('filters by genre, tag, publisher, language and years, several at once', async () => {
    expect(await titles('genres=fantasy')).toEqual(['Old'])
    expect(await titles('genres=Fantasy&genres=mystery')).toEqual(['Mid', 'Old'])
    expect(await titles('tags=signed')).toEqual(['New'])
    expect(await titles('publishers=Lantern%20Press')).toEqual(['Mid', 'Old'])
    expect(await titles('publishers=Lantern%20Press&languages=es')).toEqual(['Mid'])
    expect(await titles('yearFrom=1984&yearTo=2001')).toEqual(['Mid', 'Secret'])
    expect(await titles('yearTo=1983')).toEqual(['Old'])
    expect((await request(app).get('/api/v2/works?yearFrom=soon').set(admin.auth)).status).toBe(400)
  })

  it('offers only what is on books the person can see', async () => {
    const all = (await request(app).get('/api/v2/library/facets').set(admin.auth)).body
    expect(all.genres.map((g: { name: string }) => g.name)).toEqual(['Fantasy', 'Horror', 'Mystery'])
    expect(all.publishers).toContainEqual({ value: 'Lantern Press', name: 'Lantern Press', books: 2 })
    expect(all.years).toEqual({ min: 1969, max: 2021 })
    const some = (await request(app).get('/api/v2/library/facets').set(reader.auth)).body
    expect(some.genres.map((g: { value: string }) => g.value)).toEqual(['fantasy', 'mystery'])
    expect(some.languages.map((l: { value: string }) => l.value)).toEqual(['en', 'es'])
    expect(await titles('genres=horror', reader)).toEqual([])
  })

  it('keeps the filters in a smart shelf', async () => {
    const shelf = await request(app).post('/api/v2/shelves').set(admin.auth).send({ name: 'Old fantasy', kind: 'smart', rules: { genres: ['Fantasy'], yearTo: 1970 } })
    const shown = await request(app).get(`/api/v2/shelves/${shelf.body.id}`).set(admin.auth)
    expect(shown.body).toMatchObject({ total: 1, rules: { genres: ['fantasy'], yearTo: 1970 } })
    expect(cleanRules({ tags: 'A', publishers: ['B', 'B'] })).toEqual({ tags: ['a'], publishers: ['B'] })
  })

  it("follows edits, and a person's own genres win", async () => {
    await editBook(id.Old, { genres: ['Poetry'] }, ['builtin.open-library'])
    expect(await titles('genres=poetry')).toEqual(['Old'])
    expect(await titles('genres=fantasy')).toEqual([])
    await clearOverride('work', id.Old, 'genres')
    expect(await titles('genres=fantasy')).toEqual(['Old'])
  })

  it('keeps the genres of the book kept when two are merged', async () => {
    await mergeWorks(sequelize, id.Old, [id.Mid])
    expect((await WorkGenre.findAll({ where: { workId: id.Old } })).map((g) => g.get('genre'))).toEqual(['fantasy'])
  })

  it('fills the genre rows for books already there when the table is added', async () => {
    const umzug = migrator(sequelize)
    await umzug.down({ to: '0175-work-genres' })
    await umzug.up()
    expect((await WorkGenre.findAll()).map((g) => g.get('name')).sort()).toEqual(['Fantasy', 'Horror'])
  })
})
