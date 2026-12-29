import http from 'node:http'
import type { AddressInfo } from 'node:net'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { setState } from '../src/journal/service.js'
import { addWork } from '../src/library/catalog.js'
import { objectIn, rulesIn } from '../src/library/wish.js'
import { Library, UserLibraryGrant, Work, WorkGenre } from '../src/model/index.js'
import { aiConfig, type AiConfig } from '../src/reading/ai.js'
import { freshDatabase, userWithToken } from './helpers.js'

const asked: { system: string; user: string }[] = []
/** What the stand-in service says to each kind of request. */
let filters = '{}'
let choose: (user: string) => string = () => '{"books":[]}'
const stand = http.createServer((req, res) => {
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    const [system, user] = (JSON.parse(body).messages as { content: string }[]).map((m) => m.content)
    asked.push({ system, user })
    const content = system.includes('into filters') ? filters : choose(user)
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content } }] }))
  })
})
const numberOf = (user: string, title: string) => Number(new RegExp(`^(\\d+)\\. ${title} \\(`, 'm').exec(user)?.[1])

let sequelize: Awaited<ReturnType<typeof freshDatabase>>
let app: ReturnType<typeof createApp>
let reader: Awaited<ReturnType<typeof userWithToken>>
let guest: Awaited<ReturnType<typeof userWithToken>>
let config: AiConfig | null = null
let mine = ''
const make = async (title: string, genre: string, libraryId = mine) => {
  const work = await addWork(sequelize, { title, contributors: [{ name: `${title} Writer`, role: 'author' }], editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId, files: [] }] }] })
  await WorkGenre.create({ workId: work.get('id') as string, genre: genre.toLowerCase(), name: genre })
  return work.get('id') as string
}

beforeAll(async () => {
  sequelize = await freshDatabase()
  await new Promise<void>((r) => stand.listen(0, '127.0.0.1', r))
  config = aiConfig({ AI_URL: `http://127.0.0.1:${(stand.address() as AddressInfo).port}/v1`, AI_MODEL: 'm' })
  app = createApp(sequelize, { ai: () => config })
  reader = await userWithToken('reader', 'user')
  guest = await userWithToken('visitor', 'guest')
  mine = (await Library.create({ name: 'Books', type: 'books', folders: [] })).get('id') as string
  const other = (await Library.create({ name: 'Other', type: 'books', folders: [] })).get('id') as string
  const clock = await make('The Quiet Clock', 'Mystery')
  await Work.update({ description: '<p>A stolen <b>clock</b>.</p>' }, { where: { id: clock } })
  await setState(reader.id, await make('Old Friend', 'Mystery'), { status: 'finished' })
  await make('Star Barge', 'Space')
  await make('Secret Diary', 'Mystery', other)
  await reader.user.update({ allLibraries: false })
  await UserLibraryGrant.create({ userId: reader.id, libraryId: mine })
})
afterAll(async () => {
  stand.close()
  await sequelize.close()
})

const wish = (text: unknown, auth = reader.auth) => request(app).post('/api/v2/library/wish').send({ wish: text }).set(auth)

describe('asking for a book', () => {
  it('reads what the service answers, keeping only what this library has', () => {
    expect(objectIn('<think>{no}</think>Sure: {"a":1} there')).toEqual({ a: 1 })
    expect(() => objectIn('nothing')).toThrow(/form asked for/)
    expect(rulesIn({ genres: ['Mystery', 'Opera'], languages: 'en', format: 'scroll', status: 'unread', yearFrom: 'soon', yearTo: 1950 }, { genres: ['mystery'], tags: [], languages: ['en'] })).toEqual({ genres: ['mystery'], languages: ['en'], status: 'unread', yearTo: 1950 })
  })

  it('suggests books from the list, and tells the service only of those the person may see', async () => {
    choose = (user) => JSON.stringify({ books: [{ number: numberOf(user, 'The Quiet Clock'), why: 'A gentle puzzle.' }, { number: numberOf(user, 'The Quiet Clock'), why: 'Again.' }, { number: 99, why: 'Made up.' }] })
    const res = await wish('a gentle mystery')
    expect(res.status).toBe(200)
    expect(res.body.books.map((b: { work: { title: string }; why: string }) => [b.work.title, b.why])).toEqual([['The Quiet Clock', 'A gentle puzzle.']])
    expect(asked).toHaveLength(1)
    expect(asked[0].user).toMatch(/The Quiet Clock \(The Quiet Clock Writer; ebook; Mystery\): A stolen clock/)
    expect(asked[0].user).toMatch(/Old Friend \(.*finished\)/)
    expect(asked[0].user).not.toContain('Secret Diary')
  })

  it('narrows a large library down first', async () => {
    for (let i = 0; i < 125; i++) await make(`Barge ${i}`, 'Space')
    for (let i = 0; i < 12; i++) await make(`Case ${i}`, 'Mystery')
    asked.length = 0
    filters = '{"genres":["mystery"],"status":"unread"}'
    choose = (user) => JSON.stringify({ books: [{ number: numberOf(user, 'Case 3'), why: 'Fits.' }] })
    expect((await wish('an unread mystery')).body.books[0].work.title).toBe('Case 3')
    expect(asked).toHaveLength(2)
    expect(asked[0].user).toContain('GENRES: space; mystery')
    expect(asked[0].user).not.toContain('Barge')
    expect(asked[1].user).toContain('The Quiet Clock')
    expect(asked[1].user).not.toMatch(/Barge|Old Friend|Secret/)

    // Filters nothing passes, or none at all, still leave something to choose from.
    for (filters of ['{"yearTo":1500}', 'no idea']) {
      asked.length = 0
      choose = () => '{"books":[{"number":1,"why":"Fits."}]}'
      expect((await wish('anything')).body.books).toHaveLength(1)
      expect(asked[1].user.split('\n').filter((l) => /^\d+\. /.test(l))).toHaveLength(120)
    }
  })

  it('needs words, an account of one’s own and an AI service', async () => {
    expect((await wish(' ')).status).toBe(400)
    expect((await wish('x', guest.auth)).status).toBe(403)
    config = null
    expect((await wish('x')).status).toBe(409)
  })
})
