import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { pageFromText } from '../src/physical/progress.js'
import { Edition, ProgressEvent, WorkUserState } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize, {})
})
afterAll(() => sequelize.close())

describe('page numbers from photos', () => {
  it('takes numbers at the top or bottom of the page, the later of two facing pages', () => {
    const facing = 'THE QUIET VALLEY 124\nShe walked on through the night,\nwaiting for 3 hours or more.\n\n\n125\n'
    expect(pageFromText(facing)).toEqual({ page: 125, candidates: [124, 125] })
    expect(pageFromText('Chapter 7\nThere were 1200 soldiers.\nThey rode on.\n- 88 -', 300)).toEqual({ page: 88, candidates: [7, 88] })
    expect(pageFromText('Nothing to see here\nat all', 300).page).toBeNull()
    expect(pageFromText('Top\n9999', 300).page).toBeNull()
  })
})

describe('print progress and wishlist', () => {
  it('logs pages in a print copy and keeps a wishlist that clears when a copy is added', async () => {
    const reader = await userWithToken('print-reader', 'user')
    const other = await userWithToken('print-other', 'user')
    const work = await addWork(sequelize, { title: 'Quiet Valley', contributors: [{ name: 'Ada Example', role: 'author' }], editions: [{ format: 'ebook', holdings: [{ kind: 'local' }] }] })
    const workId = work.get('id') as string

    // Wishlist
    await request(app).put(`/api/v2/physical/wishlist/${workId}`).set(reader.auth).send({ want: true }).expect(200)
    await request(app).put(`/api/v2/physical/wishlist/${workId}`).set(other.auth).send({}).expect(200)
    const list = await request(app).get('/api/v2/physical/wishlist').set(reader.auth).expect(200)
    expect(list.body.items).toMatchObject([{ workId, title: 'Quiet Valley', authors: ['Ada Example'], formats: ['ebook'] }])
    expect((await request(app).get(`/api/v2/journal/works/${workId}`).set(reader.auth)).body.wantPrint).toBe(true)
    await request(app).put('/api/v2/physical/wishlist/00000000-0000-4000-8000-000000000000').set(reader.auth).send({ want: true }).expect(404)

    const added = await request(app).post('/api/v2/physical/copies').set(reader.auth).send({ workId, condition: 'good' })
    expect(added.status).toBe(201)
    expect(await WorkUserState.count({ where: { workId, wantPrint: true } })).toBe(0)
    expect((await request(app).get('/api/v2/physical/wishlist').set(other.auth)).body.items).toEqual([])

    // Pages
    const copy = added.body.holdingId as string
    const before = await request(app).get(`/api/v2/physical/copies/${copy}/page`).set(reader.auth).expect(200)
    expect(before.body).toMatchObject({ page: null, pages: null })
    expect((await request(app).post(`/api/v2/physical/copies/${copy}/page`).set(reader.auth).send({ page: 40 })).body.error).toContain('How many pages')
    const saved = await request(app).post(`/api/v2/physical/copies/${copy}/page`).set(reader.auth).send({ page: 40, pages: 320 }).expect(200)
    expect(saved.body).toMatchObject({ page: 40, pages: 320, finished: false })
    expect(saved.body.fraction).toBeCloseTo(0.125)
    expect((await Edition.findByPk(added.body.editionId))?.get('pageCount')).toBe(320)
    await request(app).post(`/api/v2/physical/copies/${copy}/page`).set(reader.auth).send({ page: 400 }).expect(400)
    const done = await request(app).post(`/api/v2/physical/copies/${copy}/page`).set(reader.auth).send({ page: 320 }).expect(200)
    expect(done.body.finished).toBe(true)
    const after = await request(app).get(`/api/v2/physical/copies/${copy}/page`).set(reader.auth).expect(200)
    expect(after.body).toMatchObject({ page: 320, pages: 320 })
    expect(await ProgressEvent.count({ where: { holdingId: copy } })).toBe(2)
    // Someone else's place is their own.
    expect((await request(app).get(`/api/v2/physical/copies/${copy}/page`).set(other.auth)).body.page).toBeNull()
    // Only print copies.
    const ebook = (await Edition.findOne({ where: { workId, format: 'ebook' }, include: ['holdings'] }))!
    const ebookCopy = ((ebook.get('holdings') as { get: (k: string) => string }[])[0]).get('id')
    await request(app).post(`/api/v2/physical/copies/${ebookCopy}/page`).set(reader.auth).send({ page: 2, pages: 10 }).expect(404)
  })
})
