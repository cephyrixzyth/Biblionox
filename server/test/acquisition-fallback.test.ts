import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orderHold } from '../src/acquisition/order.js'
import { findOrCreateWork, want } from '../src/acquisition/wanted.js'
import { createApp } from '../src/app.js'
import { WantedItem } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let admin: Awaited<ReturnType<typeof userWithToken>>

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize, {})
  admin = await userWithToken('admin')
})
afterAll(async () => {
  await sequelize.close()
})

const row = async (id: string) => (await WantedItem.findByPk(id))!

describe('one format first, the other if it does not turn up', () => {
  it('holds the second format until the hours are up, and drops it when the first arrives', async () => {
    const { work } = await findOrCreateWork(sequelize, { title: 'Salt and Starlight', authors: ['Mira Vale'] })
    const first = await want({ workId: work.get('id') as string, format: 'audiobook' })
    const url = `/api/v2/acquisition/wanted/${first.get('id')}`
    const res = await request(app).patch(url).set(admin.auth).send({ fallback: { format: 'ebook', hours: 24 } }).expect(200)
    expect(res.body.fallback).toEqual({ format: 'ebook', hours: 24 })
    const second = (await WantedItem.findOne({ where: { preferId: first.get('id') } }))!
    const id = second.get('id') as string
    const hours = (n: number) => Date.now() + n * 3_600_000

    // Not before the first has been looked for, however long that takes.
    expect(await orderHold(await row(id), hours(30))).toBe('Waiting for the audiobook')
    await first.update({ lastSearchedAt: new Date() })
    expect(await orderHold(await row(id), hours(23))).toBe('Waiting for the audiobook')
    expect(await orderHold(await row(id), hours(25))).toBeNull()
    await first.update({ status: 'grabbed' })
    expect(await orderHold(await row(id), hours(25))).toBe('Waiting for the audiobook')
    await first.update({ status: 'ignored' })
    expect(await orderHold(await row(id), hours(1))).toBeNull()
    await first.update({ status: 'imported' })
    expect(await orderHold(await row(id))).toBe('The audiobook arrived')
    expect((await row(id)).get('status')).toBe('ignored')

    // Wanting it again is its own wish, no longer tied to the other.
    await want({ workId: work.get('id') as string, format: 'ebook' })
    expect((await row(id)).get('preferId')).toBeNull()
  })

  it('is set, reversed and removed on the wanted list', async () => {
    const { work } = await findOrCreateWork(sequelize, { title: 'Glass Tide', authors: ['Mira Vale'] })
    const ebook = await want({ workId: work.get('id') as string, format: 'ebook' })
    const url = `/api/v2/acquisition/wanted/${ebook.get('id')}`
    await request(app).patch(url).set(admin.auth).send({ fallback: { format: 'ebook', hours: 1 } }).expect(400)
    await request(app).patch(url).set(admin.auth).send({ fallback: { format: 'audiobook', hours: -1 } }).expect(400)
    await request(app).patch(url).set(admin.auth).send({ fallback: { format: 'audiobook', hours: 6 } }).expect(200)
    const audio = (await WantedItem.findOne({ where: { preferId: ebook.get('id') } }))!
    await request(app).patch(`/api/v2/acquisition/wanted/${audio.get('id')}`).set(admin.auth).send({ fallback: { format: 'ebook', hours: 2 } }).expect(200)
    expect((await row(ebook.get('id') as string)).get('preferId')).toBe(audio.get('id'))
    expect((await row(audio.get('id') as string)).get('preferId')).toBeNull()
    const off = await request(app).patch(`/api/v2/acquisition/wanted/${audio.get('id')}`).set(admin.auth).send({ fallback: null }).expect(200)
    expect(off.body.fallback).toBeNull()
    expect((await row(ebook.get('id') as string)).get('status')).toBe('ignored')
  })
})
