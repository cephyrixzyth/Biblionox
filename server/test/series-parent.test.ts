import request from 'supertest'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { mergeNames } from '../src/housekeeping/duplicates.js'
import { addWork } from '../src/library/catalog.js'
import { Library, Series, UserLibraryGrant } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

const sequelize = await freshDatabase()
const app = createApp(sequelize)
afterAll(() => sequelize.close())
let admin: Awaited<ReturnType<typeof userWithToken>>, reader: Awaited<ReturnType<typeof userWithToken>>
const id: Record<string, string> = {}
const page = async (series: string, who = admin) => (await request(app).get(`/api/v2/series/${id[series]}`).set(who.auth)).body
const put = (series: string, body: object, who = admin) => request(app).put(`/api/v2/series/${id[series]}/parent`).set(who.auth).send(body)
const list = async (who = admin) => (await request(app).get('/api/v2/series').set(who.auth)).body.series.map((s: { name: string; books: number }) => [s.name, s.books])

beforeAll(async () => {
  admin = await userWithToken('ada')
  reader = await userWithToken('ben', 'user')
  const mine = (await Library.create({ name: 'Books', type: 'books', folders: [] })).get('id') as string
  const other = (await Library.create({ name: 'Other', type: 'books', folders: [] })).get('id') as string
  for (const [name, position, libraryId] of [['Tides', '1', mine], ['Tides', '2', mine], ['Winds', '1', other]] as const)
    await addWork(sequelize, { title: `${name} ${position}`, series: [{ name, position }], editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId, files: [] }] }] })
  for (const s of await Series.findAll()) id[s.get('name') as string] = s.get('id') as string
  await reader.user.update({ allLibraries: false })
  await UserLibraryGrant.create({ userId: reader.id, libraryId: mine })
})

it('makes a series part of a bigger one, by name and by an admin only', async () => {
  expect((await put('Tides', { name: 'The Coast' }, reader)).status).toBe(403)
  const r = await put('Tides', { name: 'The Coast', place: 2 })
  expect(r.body.parent).toMatchObject({ name: 'The Coast', place: '2' })
  id.Coast = r.body.parent.id
  await put('Winds', { name: 'the coast ', place: '1' })
  expect(await Series.count({ where: { kind: 'series' } })).toBe(3)
  expect((await page('Coast')).within).toMatchObject([{ name: 'Winds', place: '1', books: 1 }, { name: 'Tides', place: '2', books: 2 }])
})

it('counts the books of the series in it, and hides those someone may not see', async () => {
  expect(await list()).toEqual([['The Coast', 3], ['Tides', 2], ['Winds', 1]])
  expect(await list(reader)).toEqual([['The Coast', 2], ['Tides', 2]])
  expect((await page('Coast', reader)).within.map((s: { name: string }) => s.name)).toEqual(['Tides'])
})

it('is never part of itself, however far up', async () => {
  expect((await put('Tides', { name: 'Tides' })).status).toBe(400)
  expect((await put('Coast', { name: 'Tides' })).status).toBe(400)
  expect((await page('Coast')).parent).toBeNull()
})

it('keeps what was inside when series are merged, without a ring', async () => {
  await mergeNames(sequelize, 'series', id.Winds, [id.Coast])
  const winds = await page('Winds')
  expect(winds.parent).toBeNull()
  expect(winds.within.map((s: { name: string }) => s.name)).toEqual(['Tides'])
  expect((await put('Tides', { name: '' })).body.parent).toBeNull()
  expect((await page('Winds')).within).toEqual([])
})
