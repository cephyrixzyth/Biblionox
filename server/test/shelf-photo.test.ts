import http from 'node:http'
import type { AddressInfo } from 'node:net'
import request from 'supertest'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { Library, UserLibraryGrant } from '../src/model/index.js'
import { booksIn } from '../src/physical/shelf-photo.js'
import { aiConfig, type AiConfig } from '../src/reading/ai.js'
import { freshDatabase, userWithToken } from './helpers.js'

let answer = ''
let asked: { messages: { content: unknown }[] } | null = null
const stand = http.createServer((req, res) => {
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    asked = JSON.parse(body)
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: answer } }] }))
  })
})
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 1)])
let sequelize: Awaited<ReturnType<typeof freshDatabase>>
let app: ReturnType<typeof createApp>
let reader: Awaited<ReturnType<typeof userWithToken>>
let guest: Awaited<ReturnType<typeof userWithToken>>
let config: AiConfig | null = null
const send = (auth: { Authorization: string }, body: Buffer = JPEG) => request(app).post('/api/v2/physical/shelf-photo').set(auth).set('Content-Type', 'application/octet-stream').send(body)

beforeAll(async () => {
  sequelize = await freshDatabase()
  await new Promise<void>((r) => stand.listen(0, '127.0.0.1', r))
  app = createApp(sequelize, { ai: () => config })
  reader = await userWithToken('reader', 'user')
  guest = await userWithToken('visitor', 'guest')
  const mine = (await Library.create({ name: 'Books', type: 'books', folders: [] })).get('id') as string
  const other = (await Library.create({ name: 'Other', type: 'books', folders: [] })).get('id') as string
  const make = (title: string, author: string, format: 'ebook' | 'physical', libraryId = mine) =>
    addWork(sequelize, { title, contributors: [{ name: author, role: 'author' }], editions: [{ format, holdings: [format === 'physical' ? { kind: 'physical', libraryId } : { kind: 'local', libraryId, files: [] }] }] })
  await make('The Quiet Clock', 'Ada Example', 'physical')
  await make('Star Barge', 'Sam Reader', 'ebook')
  await make('Secret Diary', 'Kim Writer', 'ebook', other)
  await reader.user.update({ allLibraries: false })
  await UserLibraryGrant.create({ userId: reader.id, libraryId: mine })
})
afterAll(async () => {
  stand.close()
  await sequelize.close()
})

it('reads the books in a photo and says which are here', async () => {
  expect((await send(reader.auth)).status).toBe(409)
  config = aiConfig({ AI_URL: `http://127.0.0.1:${(stand.address() as AddressInfo).port}/v1`, AI_MODEL: 'm' })
  answer = 'Here: {"books":[{"title":"QUIET CLOCK","authors":["Example, Ada"]},{"title":"Star Barge","authors":["Someone Else"]},{"title":"Star  Barge"},{"title":"Secret Diary"},{"title":"!!"},{"title":"New One","authors":"Pat Pen"}]}'
  const res = await send(reader.auth)
  expect(res.status).toBe(200)
  expect(res.body.books).toEqual([
    { title: 'QUIET CLOCK', authors: ['Example, Ada'], existing: { workId: expect.any(String), title: 'The Quiet Clock', copies: 1 } },
    // Same title, another author: another book.
    { title: 'Star Barge', authors: ['Someone Else'], existing: null },
    { title: 'Star Barge', authors: [], existing: { workId: expect.any(String), title: 'Star Barge', copies: 0 } },
    // Here, but in a library this person can't see, so nothing is said about it.
    { title: 'Secret Diary', authors: [], existing: null },
    { title: 'New One', authors: ['Pat Pen'], existing: null }
  ])
  expect(asked!.messages[1].content).toEqual([{ type: 'text', text: expect.any(String) }, { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${JPEG.toString('base64')}` } }])
})

it('takes only pictures, and only from members', async () => {
  expect((await send(guest.auth)).status).toBe(403)
  expect((await send(reader.auth, Buffer.from('not a picture, whatever it says it is'))).status).toBe(400)
  answer = 'I see some books.'
  expect((await send(reader.auth)).status).toBeGreaterThanOrEqual(400)
  expect(booksIn({ books: 'no' })).toEqual([])
  expect(booksIn({ books: [null, { title: 5 }, { title: 'A', authors: [3, 'B'] }] })).toEqual([{ title: 'A', authors: ['B'] }])
})
