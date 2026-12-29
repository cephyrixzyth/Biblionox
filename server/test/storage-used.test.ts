import request from 'supertest'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { File, Library } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

const sequelize = await freshDatabase()
const app = createApp(sequelize)
let admin: Awaited<ReturnType<typeof userWithToken>>
let reader: Awaited<ReturnType<typeof userWithToken>>

beforeAll(async () => {
  admin = await userWithToken('admin', 'admin')
  reader = await userWithToken('reader', 'user')
  const make = async (name: string) => (await Library.create({ name, type: 'books', folders: [`/${name}`] })).get('id') as string
  const [novels, spoken] = [await make('Novels'), await make('Spoken')]
  await make('Empty')
  const add = async (title: string, format: string, libraryId: string, sizes: Record<string, number>) => {
    await addWork(sequelize, { title, editions: [{ format, holdings: [{ kind: 'local', libraryId, files: Object.keys(sizes).map((path) => ({ path })) }] }] } as never)
    for (const [path, size] of Object.entries(sizes)) await File.update({ size }, { where: { path } })
  }
  await add('Small', 'ebook', novels, { '/n/small.epub': 1000 })
  await add('Scan', 'ebook', novels, { '/n/scan.pdf': 5000 })
  await add('Long', 'audiobook', spoken, { '/s/1.mp3': 3_000_000_000, '/s/2.mp3': 4_000_000_000 })
})
afterAll(() => sequelize.close())

it('says what the libraries take up, by library and kind, and the biggest books', async () => {
  const { body, status } = await request(app).get('/api/v2/storage').set(admin.auth)
  expect(status).toBe(200)
  expect(body.total).toEqual({ bytes: 7_000_006_000, files: 4 })
  expect(body.libraries.map((l: { name: string; bytes: number; files: number }) => [l.name, l.bytes, l.files])).toEqual([['Spoken', 7_000_000_000, 2], ['Novels', 6000, 2], ['Empty', 0, 0]])
  expect(body.formats).toEqual([{ format: 'audiobook', bytes: 7_000_000_000, files: 2 }, { format: 'ebook', bytes: 6000, files: 2 }])
  expect(body.biggest.map((b: { title: string; bytes: number }) => [b.title, b.bytes])).toEqual([['Long', 7_000_000_000], ['Scan', 5000], ['Small', 1000]])
})

it('is for admins', async () => {
  expect((await request(app).get('/api/v2/storage').set(reader.auth)).status).toBe(403)
})
