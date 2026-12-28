import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { parseList } from '../src/acquisition/reading-list.js'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { Library, WantedItem, Work } from '../src/model/index.js'
import type { PluginHost } from '../src/plugins/host.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let reader: Awaited<ReturnType<typeof userWithToken>>
const asked: unknown[] = []
const plugins = {
  providers: async () => ['p'],
  manifestOf: async () => null,
  invoke: async (_id: string, _point: string, _method: string, args: unknown[]) => {
    const q = args[0] as { title?: string; isbn?: string }
    asked.push(q)
    if (q.isbn === '9780306406157') return [{ title: 'Night Ferry', authors: ['Mira Vale'], isbn: q.isbn }]
    return q.title === 'Glass Tide' ? [{ title: 'Glass Tide Companion', authors: ['Mira Vale'] }, { title: 'The Glass Tide', authors: ['Mira Vale'] }] : []
  }
} as unknown as PluginHost

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize, { plugins })
  reader = await userWithToken('reader', 'user')
  const library = await Library.create({ name: 'Books', type: 'books', folders: [] })
  await addWork(sequelize, { title: 'Salt and Starlight', contributors: [{ name: 'Mira Vale', role: 'author' }], editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId: library.get('id') as string, folder: 'salt' }] }] })
})
afterAll(async () => {
  await sequelize.close()
})

const LIST = ['# to read', 'Salt and Starlight - Mira Vale', '978-0-306-40615-7', 'Glass Tide - Mira Vale', 'Nowhere Book - Nobody', 'Glass Tide - Mira Vale'].join('\n')

describe('reading lists', () => {
  it('reads ISBNs, "Title - Author" lines and the to-read books of an export', () => {
    expect(parseList('0306406152\nHalf - Way - Mira Vale\nJust a title').lines).toMatchObject([{ isbn: '0306406152' }, { title: 'Half - Way', author: 'Mira Vale' }, { title: 'Just a title' }])
    const csv = 'Book Id,Title,Author,My Rating,Exclusive Shelf\n1,"Salt, and Light",Mira Vale,0,to-read\n2,Done One,Mira Vale,4,read\n'
    expect(parseList(csv)).toMatchObject({ skipped: 1, lines: [{ title: 'Salt, and Light', author: 'Mira Vale' }] })
    expect(() => parseList('a\n'.repeat(2001))).toThrow('at most 2000')
  })

  it('previews without adding, adds what is picked, and acts on a line once', async () => {
    const preview = () => request(app).post('/api/v2/acquisition/reading-list/preview').set(reader.auth).send({ text: LIST, format: 'ebook' })
    const first = await preview().expect(200)
    expect(first.body.rows.map((r: { status: string; title: string }) => [r.status, r.title])).toEqual([
      ['here', 'Salt and Starlight'],
      ['found', 'Night Ferry'],
      ['found', 'The Glass Tide'],
      ['notfound', 'Nowhere Book']
    ])
    expect(await WantedItem.count()).toBe(0)

    const keys = first.body.rows.map((r: { key: string }) => r.key)
    const add = await request(app).post('/api/v2/acquisition/reading-list/add').set(reader.auth).send({ keys }).expect(201)
    expect(add.body.added).toBe(2)
    expect(await WantedItem.count()).toBe(2)

    await WantedItem.update({ status: 'ignored' }, { where: {} })
    const before = asked.length
    const again = await preview()
    expect(again.body.rows.map((r: { status: string }) => r.status)).toEqual(['here', 'added', 'added', 'notfound'])
    expect((await request(app).post('/api/v2/acquisition/reading-list/add').set(reader.auth).send({ keys })).body.added).toBe(0)
    expect(asked.length).toBe(before)
    expect(await Work.count()).toBe(3)
  })

  it('is for members without age or tag limits', async () => {
    const guest = await userWithToken('guest', 'guest')
    await request(app).post('/api/v2/acquisition/reading-list/preview').set(guest.auth).send({ text: 'x', format: 'ebook' }).expect(403)
    await reader.user.update({ maxAgeRating: 12 })
    const res = await request(app).post('/api/v2/acquisition/reading-list/preview').set(reader.auth).send({ text: 'x', format: 'ebook' })
    expect(res.body.error).toContain('age or tag limits')
  })
})
