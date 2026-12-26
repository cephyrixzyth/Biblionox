import { applyPronunciations } from '@biblionox/api-client'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { Library, Series, User, UserLibraryGrant, Work, WorkSeries } from '../src/model/index.js'
import { planOf } from '../src/reading/narrate.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Awaited<ReturnType<typeof freshDatabase>>
let app: ReturnType<typeof createApp>
let auth: Record<string, string>
let other: Record<string, string>
let guest: Record<string, string>
let workId: string
let shutWork: string
let seriesId: string

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize)
  const open = (await Library.create({ name: 'Books', type: 'books', folders: ['/books'] })).get('id') as string
  const shut = (await Library.create({ name: 'Grown-ups', type: 'books', folders: ['/grown'] })).get('id') as string
  const add = async (title: string, libraryId: string) =>
    ((await addWork(sequelize, { title, editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId, files: [{ path: `/books/${title}.epub` }] }] }] })) as Work).get('id') as string
  workId = await add('Quay', open)
  shutWork = await add('Late Night', shut)
  seriesId = (await Series.create({ name: 'Harbor', sortName: 'Harbor', kind: 'series' })).get('id') as string
  await WorkSeries.create({ workId, seriesId, position: '1' })
  auth = (await userWithToken('reader', 'user')).auth
  other = (await userWithToken('other', 'user')).auth
  guest = (await userWithToken('visitor', 'guest')).auth
  const reader = (await User.findOne({ where: { username: 'reader' } }))!
  await reader.update({ allLibraries: false })
  await UserLibraryGrant.create({ userId: reader.get('id'), libraryId: open })
})
afterAll(() => sequelize.close())

const save = (body: object, who = auth) => request(app).post('/api/v2/pronunciations').set(who).send(body)
const list = async (query = `?workId=${workId}`, who = auth) => (await request(app).get(`/api/v2/pronunciations${query}`).set(who).expect(200)).body

describe('pronunciations', () => {
  it('replaces whole words, longest first, in one pass', () => {
    const rules = [
      { term: 'Ada', say: 'Ay-da' },
      { term: 'Ada Lane', say: 'Ada Layne' },
      { term: 'ay', say: 'eye' }
    ]
    expect(applyPronunciations('ADA met Ada Lane and Adam’s dog, ay. Ada’s too.', rules)).toBe('Ay-da met Ada Layne and Adam’s dog, eye. Ay-da’s too.')
    expect(applyPronunciations('Nothing (here).', [{ term: '(here)', say: 'there' }])).toBe('Nothing there.')
  })

  it('keeps one rule per word and place, the closest winning', async () => {
    await save({ term: 'Quay', say: 'kway' }).expect(201)
    await save({ term: 'quay', say: 'key', seriesId }).expect(201)
    expect((await list()).apply).toEqual([{ term: 'quay', say: 'key' }])
    await save({ term: 'Quay', say: 'kee', workId }).expect(201)
    await save({ term: 'QUAY', say: 'quee', workId }).expect(200)
    const got = await list()
    expect(got.apply).toEqual([{ term: 'QUAY', say: 'quee' }])
    expect(got.entries).toHaveLength(3)
    expect(got.series).toEqual([{ id: seriesId, name: 'Harbor' }])
    // Without a book, only what holds everywhere applies.
    expect((await list('')).apply).toEqual([{ term: 'Quay', say: 'kway' }])
  })

  it('is each person’s own, and keeps to books they may see', async () => {
    expect((await list(`?workId=${workId}`, other)).entries).toEqual([])
    const mine = (await list()).entries
    await request(app).delete(`/api/v2/pronunciations/${mine[0].id}`).set(other).expect(204)
    expect((await list()).entries).toHaveLength(3)
    await save({ term: 'a', say: 'b', workId: shutWork }).expect(404)
    await request(app).get(`/api/v2/pronunciations?workId=${shutWork}`).set(auth).expect(404)
    await save({ term: 'a', say: 'b' }, guest).expect(403)
    await save({ term: ' ', say: 'b' }).expect(400)
    await request(app).delete(`/api/v2/pronunciations/${mine[0].id}`).set(auth).expect(204)
    expect((await list()).entries).toHaveLength(2)
  })

  it('goes into what a narration speaks, without touching the headings’ pauses', () => {
    const plan = planOf([{ title: 'One', text: 'Quay\nThe quay was wet.', headings: ['Quay'], skip: false }], 'en', [{ term: 'quay', say: 'key' }])
    expect(plan.chapters[0].pieces.map((p) => p.text)).toEqual(['key', 'The key was wet.'])
    expect(plan.chapters[0].pieces[0].pause).toBeGreaterThan(plan.chapters[0].pieces[1].pause)
  })
})
