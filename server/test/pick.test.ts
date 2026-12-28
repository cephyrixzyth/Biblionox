import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { setState } from '../src/journal/service.js'
import { addWork } from '../src/library/catalog.js'
import { Library, UserLibraryGrant } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Awaited<ReturnType<typeof freshDatabase>>
let app: ReturnType<typeof createApp>
let reader: Awaited<ReturnType<typeof userWithToken>>
const id: Record<string, string> = {}

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize)
  reader = await userWithToken('reader', 'user')
  const mine = (await Library.create({ name: 'Books', type: 'books', folders: [] })).get('id') as string
  const other = (await Library.create({ name: 'Other', type: 'books', folders: [] })).get('id') as string
  const make = async (title: string, libraryId = mine, series?: string) => {
    const work = await addWork(sequelize, { title, series: series ? [{ name: series }] : [], editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId, files: [] }] }] })
    id[title] = work.get('id') as string
  }
  await make('First', mine, 'Saga')
  await make('Second', mine, 'Saga')
  await make('Dropped')
  await make('Wanted')
  await make('Secret', other)
  await reader.user.update({ allLibraries: false })
  await UserLibraryGrant.create({ userId: reader.id, libraryId: mine })
  await setState(reader.id, id.First, { status: 'finished' })
  await setState(reader.id, id.Dropped, { status: 'dnf' })
  await setState(reader.id, id.Wanted, { status: 'want' })
})
afterAll(() => sequelize.close())

const pick = async (query = '') => (await request(app).get(`/api/v2/library/pick?${query}`).set(reader.auth)).body

describe('pick for me', () => {
  it('offers only books neither finished nor given up, that the person may see', async () => {
    const seen = new Set<string>()
    for (let i = 0; i < 30; i++) seen.add((await pick()).work.title)
    expect([...seen].sort()).toEqual(['Second', 'Wanted'])
  })

  it('says why', async () => {
    expect((await pick(`skip=${id.Wanted}`)).reason).toEqual({ code: 'series', series: 'Saga' })
    expect((await pick(`skip=${id.Second}`)).reason).toEqual({ code: 'want' })
  })

  it('does not repeat until it has to, and never the one just shown when there is another', async () => {
    expect((await pick(`skip=${id.Second},${id.Wanted}`)).work.title).toBe('Second')
    expect((await pick('status=want&skip=' + id.Wanted)).work.title).toBe('Wanted')
  })

  it('follows the filters and says when nothing is left', async () => {
    expect(await pick('status=finished')).toEqual({ work: null })
    expect((await request(app).get('/api/v2/library/pick')).status).toBe(401)
  })
})
