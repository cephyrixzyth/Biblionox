import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { addWorkTags } from '../src/library/tags.js'
import { distance, parseQuery } from '../src/search/fields.js'
import { Library, UserLibraryGrant } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Awaited<ReturnType<typeof freshDatabase>>
let app: ReturnType<typeof createApp>
let admin: Awaited<ReturnType<typeof userWithToken>>
let reader: Awaited<ReturnType<typeof userWithToken>>

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize)
  admin = await userWithToken('admin')
  reader = await userWithToken('reader', 'user')
  const mine = (await Library.create({ name: 'Books', type: 'books', folders: [] })).get('id') as string
  const other = (await Library.create({ name: 'Other', type: 'books', folders: [] })).get('id') as string
  const make = async (title: string, author: string, series: string | null, releaseDate: string, libraryId = mine) =>
    (
      await addWork(sequelize, {
        title,
        contributors: [{ name: author, role: 'author' }],
        series: series ? [{ name: series }] : [],
        editions: [{ format: 'ebook', releaseDate, holdings: [{ kind: 'local', libraryId, files: [] }] }]
      })
    ).get('id') as string
  const harbor = await make('The Quiet Harbor', 'Ursula Stone', 'Tides', '1969')
  await make('Harbor Lights', 'Mina Vale', null, '2005')
  await make('Forbidden Chronicle', 'Ursula Stone', null, '1984', other)
  await addWorkTags(harbor, ['sea stories'])
  await reader.user.update({ allLibraries: false })
  await UserLibraryGrant.create({ userId: reader.id, libraryId: mine })
})
afterAll(() => sequelize.close())

const list = async (q: string, who = admin) => (await request(app).get(`/api/v2/works?q=${encodeURIComponent(q)}`).set(who.auth)).body
const titles = (body: { works: { title: string }[] }) => body.works.map((w) => w.title).sort()
const search = async (q: string, who = admin) => (await request(app).get(`/api/v2/search?q=${encodeURIComponent(q)}`).set(who.auth)).body

describe('search words', () => {
  it('reads field words, quoted values and year spans', () => {
    expect(parseQuery('harbor author:"Le Guin" year:1960-1969 Re:Zero')).toEqual({ rest: 'harbor Re:Zero', fields: [{ field: 'author', value: 'le guin' }], years: [{ from: 1960, to: 1969 }] })
    expect(parseQuery('year:soon').rest).toBe('year:soon')
    expect(distance('habror', 'harbor', 2)).toBe(1)
    expect(distance('cat', 'dog', 1)).toBe(2)
  })

  it('looks only where told, on the Library page and in the search', async () => {
    expect(titles(await list('author:stone'))).toEqual(['Forbidden Chronicle', 'The Quiet Harbor'])
    expect(titles(await list('harbor year:2000-2010'))).toEqual(['Harbor Lights'])
    expect(titles(await list('series:tides'))).toEqual(['The Quiet Harbor'])
    expect(titles(await list('tag:"sea stories"'))).toEqual(['The Quiet Harbor'])
    expect(titles(await list('title:lights'))).toEqual(['Harbor Lights'])
    const found = await search('author:stone year:1969')
    expect(titles(found)).toEqual(['The Quiet Harbor'])
    expect(found.authors).toEqual([])
  })

  it('forgives a slip only when nothing matches as written', async () => {
    const body = await list('quiet habror')
    expect(body).toMatchObject({ corrected: 'quiet harbor', total: 1 })
    expect((await list('harbor')).corrected).toBeUndefined()
    expect(await search('author:ursla')).toMatchObject({ corrected: 'author:ursula', totalWorks: 2 })
    expect((await search('qzxv')).totalWorks).toBe(0)
    const ids = (await request(app).get('/api/v2/work-ids?q=habror').set(admin.auth)).body
    expect(ids.total).toBe(2)
  })

  it('never guesses a word from a book the person may not see', async () => {
    expect(await search('cronicle', admin)).toMatchObject({ corrected: 'chronicle' })
    const theirs = await search('cronicle', reader)
    expect(theirs.corrected).toBeUndefined()
    expect(theirs.totalWorks).toBe(0)
  })
})
