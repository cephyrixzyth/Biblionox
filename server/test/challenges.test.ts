import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { upsertRead } from '../src/journal/service.js'
import { mergeWorks } from '../src/housekeeping/duplicates.js'
import { addWork } from '../src/library/catalog.js'
import { Work } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let ada: Awaited<ReturnType<typeof userWithToken>>
let ben: Awaited<ReturnType<typeof userWithToken>>
let finished = ''
let unread = ''
let id = ''

const book = async (title: string) => ((await addWork(sequelize, { title, editions: [{ format: 'ebook', holdings: [{ kind: 'local', files: [] }] }] })) as Work).get('id') as string

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize)
  ada = await userWithToken('ada', 'user')
  ben = await userWithToken('ben', 'user')
  finished = await book('Orbit Notes')
  unread = await book('Quiet Fields')
  await upsertRead({ userId: ada.id, workId: finished, outcome: 'finished', finishedAt: new Date('2026-03-01') })
})
afterAll(() => sequelize.close())

describe('reading challenges', () => {
  it('starts a card from a list of prompts', async () => {
    const r = await request(app).post('/api/v2/challenges').set(ada.auth).send({ name: ' Winter card ', prompts: ['A blue cover', ' ', 'Set at sea'] })
    expect(r.status).toBe(201)
    id = r.body.id
    expect(r.body.name).toBe('Winter card')
    expect(r.body.prompts.map((p: { text: string; done: boolean }) => [p.text, p.done])).toEqual([['A blue cover', false], ['Set at sea', false]])
  })

  it.each([[{ name: '', prompts: ['x'] }], [{ name: 'x', prompts: [] }], [{ name: 'x', prompts: Array(101).fill('y') }], [{ name: 'x', prompts: [3] }]])('refuses a card without a name or with a wrong list', async (body) => {
    expect((await request(app).post('/api/v2/challenges').set(ada.auth).send(body)).status).toBe(400)
  })

  it('offers the books the person has finished', async () => {
    const r = await request(app).get('/api/v2/challenges/books').set(ada.auth)
    expect(r.body.books.map((b: { id: string }) => b.id)).toEqual([finished])
    expect((await request(app).get('/api/v2/challenges/books').set(ben.auth)).body.books).toEqual([])
  })

  it('ticks a prompt off with a book, or without one, and unticks it', async () => {
    const [first, second] = (await request(app).get('/api/v2/challenges').set(ada.auth)).body.challenges[0].prompts
    await request(app).put(`/api/v2/challenges/${id}/prompts/${first.id}`).set(ada.auth).send({ done: true, workId: finished })
    await request(app).put(`/api/v2/challenges/${id}/prompts/${second.id}`).set(ada.auth).send({ done: true })
    let card = (await request(app).get('/api/v2/challenges').set(ada.auth)).body.challenges[0]
    expect(card.prompts[0]).toMatchObject({ done: true, book: { id: finished, title: 'Orbit Notes' } })
    expect(card.prompts[1]).toMatchObject({ done: true, book: null })
    await request(app).put(`/api/v2/challenges/${id}/prompts/${first.id}`).set(ada.auth).send({ done: false })
    card = (await request(app).get('/api/v2/challenges').set(ada.auth)).body.challenges[0]
    expect(card.prompts[0]).toMatchObject({ done: false, book: null })
  })

  it('refuses a book that is not there', async () => {
    const [first] = (await request(app).get('/api/v2/challenges').set(ada.auth)).body.challenges[0].prompts
    const r = await request(app).put(`/api/v2/challenges/${id}/prompts/${first.id}`).set(ada.auth).send({ done: true, workId: '0b9e4f9c-1111-4222-8333-944455556666' })
    expect(r.status).toBe(400)
  })

  it('keeps the tick when its book is taken out of the library', async () => {
    const [first] = (await request(app).get('/api/v2/challenges').set(ada.auth)).body.challenges[0].prompts
    await request(app).put(`/api/v2/challenges/${id}/prompts/${first.id}`).set(ada.auth).send({ done: true, workId: unread })
    await Work.destroy({ where: { id: unread } })
    const card = (await request(app).get('/api/v2/challenges').set(ada.auth)).body.challenges[0]
    expect(card.prompts[0]).toMatchObject({ done: true, book: null })
  })

  it('follows a book that is merged into another', async () => {
    const [first, second] = (await request(app).get('/api/v2/challenges').set(ada.auth)).body.challenges[0].prompts
    const copy = await book('Orbit Notes (again)')
    await request(app).put(`/api/v2/challenges/${id}/prompts/${first.id}`).set(ada.auth).send({ done: true, workId: copy })
    await request(app).put(`/api/v2/challenges/${id}/prompts/${second.id}`).set(ada.auth).send({ done: false })
    await mergeWorks(sequelize, finished, [copy])
    const card = (await request(app).get('/api/v2/challenges').set(ada.auth)).body.challenges[0]
    expect(card.prompts[0]).toMatchObject({ done: true, book: { id: finished } })
  })

  it("keeps one person's cards from another", async () => {
    expect((await request(app).get('/api/v2/challenges').set(ben.auth)).body.challenges).toEqual([])
    expect((await request(app).delete(`/api/v2/challenges/${id}`).set(ben.auth)).status).toBe(404)
    expect((await request(app).delete(`/api/v2/challenges/${id}`).set(ada.auth)).status).toBe(204)
    expect((await request(app).get('/api/v2/challenges').set(ada.auth)).body.challenges).toEqual([])
  })
})
