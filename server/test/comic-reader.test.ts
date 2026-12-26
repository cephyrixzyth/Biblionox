import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { recordSource } from '../src/library/metadata.js'
import { findOrCreateSeries } from '../src/library/people.js'
import { Edition, Holding, Library, ReadingView, UserLibraryGrant, WorkSeries } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let me: Awaited<ReturnType<typeof userWithToken>>
let other: Awaited<ReturnType<typeof userWithToken>>
let guest: Awaited<ReturnType<typeof userWithToken>>
let kid: Awaited<ReturnType<typeof userWithToken>>
let comics = ''
let manga = ''
const made: Record<string, { work: string; holding: string }> = {}

async function book(name: string, library: string, series?: string, position?: string, ageRating?: number) {
  const work = await addWork(sequelize, { title: name, editions: [{ format: 'comic', holdings: [{ kind: 'local', libraryId: library, files: [{ path: `/nowhere/${name}.cbz` }] }] }] })
  if (ageRating !== undefined) await work.update({ ageRating })
  if (series) await WorkSeries.create({ workId: work.get('id'), seriesId: (await findOrCreateSeries(series)).get('id'), position: position ?? null })
  const edition = await Edition.findOne({ where: { workId: work.get('id') as string } })
  const holding = await Holding.findOne({ where: { editionId: edition!.get('id') as string } })
  made[name] = { work: work.get('id') as string, holding: holding!.get('id') as string }
}

const view = (name: string, who = me) => request(app).get(`/api/v2/holdings/${made[name].holding}/reading-view`).set(who.auth)
const put = (name: string, body: object, who = me) => request(app).put(`/api/v2/holdings/${made[name].holding}/reading-view`).set(who.auth).send(body)

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize)
  me = await userWithToken('reader', 'user')
  other = await userWithToken('other', 'user')
  guest = await userWithToken('visitor', 'guest')
  kid = await userWithToken('kid', 'user')
  comics = (await Library.create({ name: 'Comics', type: 'comics' })).get('id') as string
  manga = (await Library.create({ name: 'Manga', type: 'manga' })).get('id') as string
  await book('Harbour 1', comics, 'Harbour', '1')
  await book('Harbour 2', comics, 'Harbour', '2')
  await book('Fox 1', manga, 'Fox', '1')
  await book('Loose', comics)
  await kid.user.update({ allLibraries: false })
  await UserLibraryGrant.create({ userId: kid.id, libraryId: comics })
})
afterAll(() => sequelize.close())

describe('comic reading view', () => {
  it('opens manga right to left and other comics left to right', async () => {
    expect((await view('Fox 1').expect(200)).body.defaults).toEqual({ rtl: true })
    expect((await view('Harbour 1').expect(200)).body).toMatchObject({ book: null, defaults: { rtl: false }, series: { name: 'Harbour', view: null } })
    expect((await view('Loose').expect(200)).body.series).toBeNull()
  })

  it("takes the book's own mark over the kind of library", async () => {
    await recordSource('work', made.Loose.work, 'file', 'rightToLeft', true)
    expect((await view('Loose').expect(200)).body.defaults.rtl).toBe(true)
    await recordSource('work', made['Fox 1'].work, 'user', 'rightToLeft', false)
    expect((await view('Fox 1').expect(200)).body.defaults.rtl).toBe(false)
  })

  it('keeps a choice per person, per book and per series', async () => {
    await put('Harbour 1', { scope: 'book', view: { layout: 'double' } }).expect(200)
    await put('Harbour 1', { scope: 'book', view: { rtl: true } }).expect(200)
    expect((await view('Harbour 1')).body.book).toEqual({ layout: 'double', rtl: true })
    expect((await view('Harbour 2')).body.book).toBeNull()
    expect((await view('Harbour 1', other)).body.book).toBeNull()

    const res = await put('Harbour 1', { scope: 'series', view: { layout: 'webtoon', rtl: false } }).expect(200)
    // The book follows its series again.
    expect(res.body.book).toBeNull()
    expect((await view('Harbour 2')).body.series.view).toEqual({ layout: 'webtoon', rtl: false })
  })

  it('goes back to the defaults on reset', async () => {
    await put('Harbour 2', { scope: 'book', view: { crop: true } }).expect(200)
    await request(app).delete(`/api/v2/holdings/${made['Harbour 2'].holding}/reading-view`).set(me.auth).expect(200)
    expect((await view('Harbour 2')).body).toMatchObject({ book: null, series: { view: null } })
    expect(await ReadingView.count({ where: { userId: me.id } })).toBe(0)
  })

  it('refuses settings it does not know the value of, and a series view for a book in none', async () => {
    await put('Harbour 1', { scope: 'book', view: { layout: 'sideways' } }).expect(400)
    await put('Harbour 1', { scope: 'book', view: { rtl: 'yes' } }).expect(400)
    await put('Harbour 1', { scope: 'library', view: {} }).expect(400)
    await put('Loose', { scope: 'series', view: { rtl: true } }).expect(400)
  })

  it('answers only for books the person may see, and keeps nothing for guests', async () => {
    await view('Fox 1', kid).expect(404)
    await put('Fox 1', { scope: 'book', view: { rtl: true } }, kid).expect(404)
    await view('Harbour 1', guest).expect(200)
    await put('Harbour 1', { scope: 'book', view: { rtl: true } }, guest).expect(403)
  })
})
