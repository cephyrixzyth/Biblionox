import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { Library, Read, User, Work, WorkUserState } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

const sequelize = await freshDatabase()
const app = createApp(sequelize, {})
const ids: Record<string, string> = {}
let admin: Awaited<ReturnType<typeof userWithToken>>
let member: Awaited<ReturnType<typeof userWithToken>>
const all = ['reading', 'finished', 'favourites', 'ratings']

beforeAll(async () => {
  admin = await userWithToken('keeper')
  member = await userWithToken('login-name', 'user')
  const other = await userWithToken('other', 'user')
  const library = await Library.create({ name: 'Books', type: 'books' })
  for (const title of ['Now', 'Old', 'New', 'Secret', 'Undated', 'Theirs']) {
    const w = await addWork(sequelize, { title, contributors: [{ name: 'Mira Vale', role: 'author' }], editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId: library.get('id') as string, files: [] }] }] })
    ids[title] = w.get('id') as string
  }
  const state = (title: string, fields: object, userId = member.id) => WorkUserState.create({ userId, workId: ids[title], ...fields })
  const read = (title: string, finishedAt: Date | null, userId = member.id) => Read.create({ userId, workId: ids[title], outcome: 'finished', finishedAt })
  await state('Now', { status: 'reading' })
  await state('Old', { status: 'finished', rating: 4.5, favourite: true, review: 'Between us' })
  await state('Secret', { status: 'reading', favourite: true, private: true, rating: 1 })
  await state('Theirs', { status: 'reading', favourite: true }, other.id)
  await read('Old', new Date('2019-05-01'))
  await read('Undated', null)
  await read('New', new Date())
  await read('New', new Date('2018-01-01'))
  await read('Secret', new Date())
  await read('Theirs', new Date(), other.id)
  await request(app).put('/api/v2/admin/share-links').set(admin.auth).send({ enabled: true }).expect(200)
})
afterAll(() => sequelize.close())

const make = (profile: unknown, who = member) => request(app).post('/api/v2/share-links').set(who.auth).send({ profile })
const open = async (profile: unknown) => {
  const { body } = await make(profile).expect(201)
  return `/api/v2/shared/${/#\/shared\/([\w-]+)$/.exec(body.url)![1]}`
}
const titles = (list: { title: string }[]) => list.map((b) => b.title)

describe('a link to your own reading', () => {
  it('shows what was ticked under the name given, and no private book', async () => {
    const res = await request(app).get(await open({ name: ' Mo ', parts: all })).expect(200)
    expect(res.body).toMatchObject({ kind: 'profile', name: 'Mo', finishedCount: 3, thisYear: 1 })
    expect(titles(res.body.reading)).toEqual(['Now'])
    expect(titles(res.body.finished)).toEqual(['New', 'Old', 'Undated'])
    expect(res.body.favourites).toEqual([{ id: ids.Old, title: 'Old', authors: ['Mira Vale'], rating: 4.5 }])
    const text = JSON.stringify(res.body)
    for (const never of ['Secret', 'Theirs', 'login-name', 'Between us', member.id]) expect(text).not.toContain(never)
  })

  it('leaves out what was not ticked', async () => {
    const res = await request(app).get(await open({ name: 'Mo', parts: ['favourites', 'made-up'] })).expect(200)
    expect(res.body).toEqual({ kind: 'profile', name: 'Mo', reading: [], finished: [], favourites: [{ id: ids.Old, title: 'Old', authors: ['Mira Vale'], rating: null }] })
  })

  it('gives covers only for the books on the page', async () => {
    const url = await open({ name: 'Mo', parts: ['reading'] })
    const why = async (title: string) => (await request(app).get(`${url}/covers/${ids[title]}`)).status
    // None of these have a picture of their own, so a drawn one or none is the answer; the rest are refused.
    const { profileShows } = await import('../src/sharing/profile.js')
    const { accessFor } = await import('../src/auth/access.js')
    const access = await accessFor((await User.findByPk(member.id))!)
    const on = (title: string, parts: string[]) => profileShows({ name: 'Mo', parts: parts as never }, access, ids[title])
    expect(await on('Now', ['reading'])).toBe(true)
    expect(await on('Old', ['reading'])).toBe(false)
    expect(await on('Old', ['finished'])).toBe(true)
    expect(await on('Secret', all)).toBe(false)
    expect(await on('Theirs', all)).toBe(false)
    for (const title of ['Old', 'Secret', 'Theirs']) expect(await why(title)).toBe(404)
    await request(app).get(`${url}/files/${ids.Now}`).expect(404)
  })

  it('needs a name and something to show, and is one thing at a time', async () => {
    for (const bad of [{ name: '', parts: all }, { name: 'x'.repeat(61), parts: all }, { name: 'Mo', parts: [] }, { name: 'Mo', parts: ['ratings'] }, { name: 'Mo' }, 'Mo']) await make(bad).expect(400)
    await request(app).post('/api/v2/share-links').set(member.auth).send({ profile: { name: 'Mo', parts: all }, workId: ids.Now }).expect(400)
    await request(app).post('/api/v2/share-links').set(member.auth).send({ profile: { name: 'Mo', parts: all }, downloads: true }).expect(400)
  })

  it('follows changes, and lists its own links apart from those to books', async () => {
    const url = await open({ name: 'Mo', parts: ['reading'] })
    await WorkUserState.update({ private: true }, { where: { userId: member.id, workId: ids.Now } })
    expect((await request(app).get(url)).body.reading).toEqual([])
    await WorkUserState.update({ private: false }, { where: { userId: member.id, workId: ids.Now } })
    await request(app).post('/api/v2/share-links').set(member.auth).send({ workId: ids.Now }).expect(201)
    const mine = (await request(app).get('/api/v2/share-links?profile=1').set(member.auth)).body.links
    expect(mine.length).toBeGreaterThan(0)
    expect(mine.every((l: { profile: unknown }) => l.profile)).toBe(true)
    const seen = (await request(app).get('/api/v2/admin/share-links').set(admin.auth)).body.links
    expect(seen.find((l: { profile: unknown }) => l.profile)).toMatchObject({ title: 'Mo', username: 'login-name' })
  })

  it('leaves out books its owner may no longer see, and stops for a child', async () => {
    const url = await open({ name: 'Mo', parts: all })
    await Work.update({ ageRating: 18 }, { where: { id: ids.New } })
    await User.update({ maxAgeRating: 12 }, { where: { id: member.id } })
    await request(app).get(url).expect(404)
    await make({ name: 'Mo', parts: all }).expect(403)
    expect((await request(app).get('/api/v2/share-links?profile=1').set(member.auth)).body.allowed).toBe(false)
    await User.update({ maxAgeRating: null }, { where: { id: member.id } })
    await request(app).get(url).expect(200)
  })
})
