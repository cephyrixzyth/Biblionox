import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { closeArrivedRequests, linkRequest } from '../src/acquisition/arrivals.js'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { BookRequest, Library, UserLibraryGrant, WantedItem } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let admin: Awaited<ReturnType<typeof userWithToken>>
let reader: Awaited<ReturnType<typeof userWithToken>>
let limited: Awaited<ReturnType<typeof userWithToken>>
let libraryId = ''

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize, {})
  admin = await userWithToken('admin')
  reader = await userWithToken('reader', 'user')
  limited = await userWithToken('limited', 'user')
  libraryId = (await Library.create({ name: 'Books', type: 'books', folders: [] })).get('id') as string
  const other = await Library.create({ name: 'Other', type: 'books', folders: [] })
  await limited.user.update({ allLibraries: false })
  await UserLibraryGrant.create({ userId: limited.id, libraryId: other.get('id') })
})
afterAll(async () => {
  await sequelize.close()
})

const ask = (userId: string, title: string, extra: Record<string, unknown> = {}) => BookRequest.create({ userId, title, author: 'Mira Vale', format: 'ebook', status: 'pending', ...extra })
const arrive = (title: string, extra: { isbn?: string; author?: string; format?: 'ebook' | 'audiobook' } = {}) =>
  addWork(sequelize, {
    title,
    contributors: [{ name: extra.author ?? 'Mira Vale', role: 'author' }],
    editions: [{ format: extra.format ?? 'ebook', isbn: extra.isbn, holdings: [{ kind: 'local', libraryId, folder: title }] }]
  })
const state = async (r: BookRequest) => (await r.reload()).get('status')

describe('requests close themselves', () => {
  it('matches the exact cleaned title and author, or the ISBN, in the asked format', async () => {
    const byTitle = await ask(reader.id, 'The Glass Tide')
    const initials = await ask(reader.id, 'Salt', { author: 'J. R. Stone' })
    const byIsbn = await ask(reader.id, 'Whatever it was called', { author: null, isbn: '0306406152' })
    const sequel = await ask(reader.id, 'Night Ferry Returns')
    const stranger = await ask(reader.id, 'Harbor Lights', { author: 'John Vale' })
    const audio = await ask(reader.id, 'Lamp Keeper', { format: 'audiobook' })
    await arrive('Glass Tide: A Novel')
    await arrive('Salt', { author: 'Stone, J.R.' })
    await arrive('Another Name Entirely', { isbn: '9780306406157' })
    await arrive('Night Ferry')
    await arrive('Harbor Lights')
    await arrive('Lamp Keeper')
    expect(await closeArrivedRequests(undefined)).toBe(3)
    for (const r of [byTitle, initials, byIsbn]) expect(await state(r)).toBe('available')
    for (const r of [sequel, stranger, audio]) expect(await state(r)).toBe('pending')
    expect(await closeArrivedRequests(undefined)).toBe(0)
  })

  it('stops looking for the record the request made, and waits for a copy the person can see', async () => {
    const own = await addWork(sequelize, { title: 'Far Shore' })
    const mine = await ask(reader.id, 'Far Shore', { status: 'approved', workId: own.get('id') })
    const wanted = await WantedItem.create({ workId: own.get('id'), format: 'ebook', status: 'wanted', requestId: mine.get('id') })
    await mine.update({ wantedId: wanted.get('id') })
    const hidden = await ask(limited.id, 'Far Shore')
    const work = await arrive('Far Shore')
    await closeArrivedRequests(undefined)
    expect((await mine.reload()).get('workId')).toBe(work.get('id'))
    expect((await wanted.reload()).get('status')).toBe('ignored')
    expect(await state(hidden)).toBe('pending')
  })

  it('lets an admin link a request to a book by hand', async () => {
    const r = await ask(reader.id, 'That blue one', { author: null })
    const theirs = await ask(limited.id, 'That blue one', { author: null })
    const work = await arrive('Blue Water')
    const url = `/api/v2/requests/${r.get('id')}/link`
    await request(app).post(url).set(reader.auth).send({ workId: work.get('id') }).expect(403)
    const res = await request(app).post(url).set(admin.auth).send({ workId: work.get('id') })
    expect(res.body).toMatchObject({ status: 'available', workId: work.get('id') })
    await expect(linkRequest(undefined, theirs.get('id') as string, work.get('id') as string, admin.id)).rejects.toThrow("can't see that book")
    await expect(linkRequest(undefined, r.get('id') as string, work.get('id') as string, admin.id)).rejects.toThrow('already in the library')
    const bare = await addWork(sequelize, { title: 'No Copies' })
    await expect(linkRequest(undefined, theirs.get('id') as string, bare.get('id') as string, admin.id)).rejects.toThrow('no copy')
  })
})
