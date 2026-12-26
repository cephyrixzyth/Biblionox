import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.js'
import { record, tidyActivity } from '../src/activity/log.js'
import { addWork } from '../src/library/catalog.js'
import { ActivityEvent, Edition, Holding, Library } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize, {})
})
afterAll(() => sequelize.close())

describe('activity log', () => {
  it("records changes to the shared library, not anyone's own reading", async () => {
    const admin = await userWithToken('keeper')
    const reader = await userWithToken('reader', 'user')
    const lib = await Library.create({ name: 'Books', type: 'books', folders: [] })
    const one = await addWork(sequelize, { title: 'Iron Tide', contributors: [{ name: 'Ada Rowe', role: 'author' }], editions: [{ format: 'ebook', holdings: [{ kind: 'local' }] }] })
    const two = await addWork(sequelize, { title: 'Iron Tide', contributors: [{ name: 'Ada Rowe', role: 'author' }], editions: [{ format: 'audiobook', holdings: [{ kind: 'local' }] }] })
    await record('Scan added a format or copy', { workId: two.get('id') as string, summary: 'Iron Tide.m4b' })

    await request(app).patch(`/api/v2/admin/libraries/${lib.get('id')}`).set(admin.auth).send({ name: 'All books' }).expect(200)
    const holding = await Holding.findOne({ include: [{ model: Edition, as: 'edition', where: { workId: one.get('id') } }] })
    await request(app).post('/api/v2/progress').set(reader.auth).send({ holdingId: holding!.get('id'), fraction: 0.3 })
    // A refused change isn't a change.
    await request(app).patch(`/api/v2/admin/libraries/${lib.get('id')}`).set(admin.auth).send({ name: '' }).expect(400)
    await request(app).post('/api/v2/duplicates/merge').set(admin.auth).send({ keep: one.get('id'), workIds: [two.get('id')] }).expect(200)
    // Events are written after the answer has gone out.
    await vi.waitFor(async () => expect(await ActivityEvent.count()).toBe(3), 5000)

    const all = (await request(app).get('/api/v2/activity').set(admin.auth).expect(200)).body.events
    expect(all.map((e: { action: string }) => e.action)).toEqual(['POST /duplicates/merge', 'PATCH /admin/libraries/:id', 'Scan added a format or copy'])
    expect(all[0]).toMatchObject({ username: 'keeper', summary: 'Merged 2 books into one', workId: one.get('id') })
    // The merged book's history came with it.
    const book = (await request(app).get(`/api/v2/works/${one.get('id')}/activity`).set(admin.auth).expect(200)).body.events
    expect(book.map((e: { action: string }) => e.action)).toEqual(['POST /duplicates/merge', 'Scan added a format or copy'])
    await request(app).get('/api/v2/activity').set(reader.auth).expect(403)

    await ActivityEvent.update({ at: new Date(Date.now() - 400 * 86_400_000) }, { where: { action: 'Scan added a format or copy' } })
    expect(await tidyActivity()).toBe(1)
  })
})
