import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { letterOf, letterStarts } from '../src/library/letters.js'
import { Library } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Awaited<ReturnType<typeof freshDatabase>>
let app: ReturnType<typeof createApp>
let admin: Awaited<ReturnType<typeof userWithToken>>

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize)
  admin = await userWithToken('admin')
  const libraryId = (await Library.create({ name: 'Books', type: 'books', folders: [] })).get('id') as string
  for (const [title, author] of [['1984', 'Zed'], ['Apple', 'Young'], ['Avocado', ''], ['The Cherry', 'Bo']]) {
    await addWork(sequelize, { title, contributors: author ? [{ name: author, role: 'author' }] : [], series: [{ name: `${title} set` }], editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId, files: [] }] }] })
  }
})
afterAll(() => sequelize.close())

const get = async (path: string) => (await request(app).get(path).set(admin.auth)).body

describe('letter strip', () => {
  it('files accented letters with their plain ones and the rest under #', () => {
    expect(['Émile', 'zoo', '9 lives', '  ', null].map(letterOf)).toEqual(['E', 'Z', '#', '#', '#'])
    expect(letterStarts(['1', 'a', 'A2', 'b'])).toEqual([
      { letter: '#', offset: 0 },
      { letter: 'A', offset: 1 },
      { letter: 'B', offset: 3 }
    ])
  })

  it('says where each letter starts by title and by author', async () => {
    expect((await get('/api/v2/library/letters')).letters).toEqual([
      { letter: '#', offset: 0 },
      { letter: 'A', offset: 1 },
      { letter: 'C', offset: 3 }
    ])
    expect((await get('/api/v2/works?sort=author')).works.map((w: { title: string }) => w.title)).toEqual(['The Cherry', 'Apple', '1984', 'Avocado'])
    expect((await get('/api/v2/library/letters?sort=author')).letters).toEqual([
      { letter: 'B', offset: 0 },
      { letter: 'Y', offset: 1 },
      { letter: 'Z', offset: 2 },
      { letter: '#', offset: 3 }
    ])
    expect((await get('/api/v2/library/letters?sort=added')).letters).toEqual([])
  })

  it('does the same for the series and author lists', async () => {
    expect((await get('/api/v2/authors?letters=1&limit=1')).letters.map((l: { letter: string }) => l.letter)).toEqual(['B', 'Y', 'Z'])
    expect((await get('/api/v2/series?letters=1')).letters).toHaveLength(3)
    expect((await get('/api/v2/series')).letters).toBeUndefined()
  })
})
