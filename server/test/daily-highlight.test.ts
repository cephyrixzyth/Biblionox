import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { accessFor } from '../src/auth/access.js'
import { addWork } from '../src/library/catalog.js'
import { highlightOfTheDay } from '../src/library/daily-highlight.js'
import { upsertAnnotation } from '../src/library/annotations.js'
import { Annotation, Library, User, Work } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let auth: Record<string, string>
let otherAuth: Record<string, string>
let userId = ''
let workId = ''

const day = (n: number) => new Date(Date.UTC(2026, 4, n, 12))
const made = new Date(Date.UTC(2026, 0, 1))

const mark = async (text: string, createdAt = made) =>
  (await upsertAnnotation({ userId, source: 'app', kind: 'highlight', workId, text, locator: 'page:3', createdAt })).annotation.get('id') as string

const pick = async (at: Date) => (await highlightOfTheDay(userId, await accessFor((await User.findByPk(userId))!), 'UTC', at))?.get('id') ?? null

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize)
  const libraryId = (await Library.create({ name: 'Books', type: 'books', folders: ['/books'] })).get('id') as string
  const w = (await addWork(sequelize, { title: 'Harbor Signal', contributors: [{ name: 'Sam Reader', role: 'author' }], editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId, files: [{ path: '/books/h.epub' }] }] }] })) as Work
  workId = w.get('id') as string
  const u = await userWithToken('reader', 'user')
  userId = u.id
  auth = u.auth
  otherAuth = (await userWithToken('neighbour', 'user')).auth
})
afterAll(() => sequelize.close())

describe('highlight of the day', () => {
  it('has nothing to show before there are highlights', async () => {
    const res = await request(app).get('/api/v2/annotations/daily').set(auth).expect(200)
    expect(res.body.highlight).toBeNull()
    const home = await request(app).get('/api/v2/home').set(auth).expect(200)
    expect(home.body.rows.map((r: { id: string }) => r.id)).not.toContain('highlight')
  })

  it('keeps one all day, whatever is highlighted during it', async () => {
    for (let i = 0; i < 12; i++) await mark(`The tide keeps its own calendar, part ${i}.`)
    await mark('tide')
    const first = await pick(day(10))
    expect(first).toBeTruthy()
    for (let i = 0; i < 12; i++) await mark(`Something marked this very day, number ${i}.`, day(10))
    expect(await pick(new Date(day(10).getTime() + 6 * 3_600_000))).toBe(first)
    // Over a fortnight it moves around, and never lands on a single word.
    const seen = new Set<unknown>()
    for (let d = 1; d <= 14; d++) {
      const id = await pick(day(d))
      seen.add(id)
      expect((await Annotation.findByPk(id as string))!.get('text')).not.toBe('tide')
    }
    expect(seen.size).toBeGreaterThan(3)
  })

  it('names the book and leaves out one asked not to be shown again', async () => {
    const res = await request(app).get('/api/v2/annotations/daily?tz=Europe/Madrid').set(auth).expect(200)
    expect(res.body.highlight).toMatchObject({ workTitle: 'Harbor Signal', workAuthor: 'Sam Reader', locator: 'page:3' })
    const id = res.body.highlight.id as string
    const before = (await Annotation.findByPk(id))!.get('updatedAt')
    await request(app).post(`/api/v2/annotations/${id}/skip-daily`).set(otherAuth).expect(404)
    await request(app).post(`/api/v2/annotations/${id}/skip-daily`).set(auth).expect(204)
    const next = await request(app).get('/api/v2/annotations/daily?tz=Europe/Madrid').set(auth).expect(200)
    expect(next.body.highlight.id).not.toBe(id)
    expect((await Annotation.findByPk(id))!.get('updatedAt')).toEqual(before)
    const home = await request(app).get('/api/v2/home').set(auth).expect(200)
    expect(home.body.rows.map((r: { id: string }) => r.id)).toContain('highlight')
  })

  it('shows nothing from books a person may no longer see', async () => {
    await User.update({ allLibraries: false }, { where: { id: userId } })
    try {
      expect((await request(app).get('/api/v2/annotations/daily').set(auth).expect(200)).body.highlight).toBeNull()
    } finally {
      await User.update({ allLibraries: true }, { where: { id: userId } })
    }
  })

  it('is one of the person’s own', async () => {
    expect((await request(app).get('/api/v2/annotations/daily').set(otherAuth).expect(200)).body.highlight).toBeNull()
  })
})
