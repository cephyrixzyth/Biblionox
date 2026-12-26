import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { setState } from '../src/journal/service.js'
import { addWork } from '../src/library/catalog.js'
import { seriesGaps } from '../src/library/series-gaps.js'
import { Library, Series, UserLibraryGrant } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Awaited<ReturnType<typeof freshDatabase>>
let app: ReturnType<typeof createApp>
let reader: Awaited<ReturnType<typeof userWithToken>>
const id: Record<string, string> = {}
let seriesId = ''

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize)
  reader = await userWithToken('reader', 'user')
  const mine = (await Library.create({ name: 'Books', type: 'books', folders: [] })).get('id') as string
  const other = (await Library.create({ name: 'Other', type: 'books', folders: [] })).get('id') as string
  for (const [position, libraryId] of [['1', mine], ['2', other], ['2.5', mine], ['5', mine], ['7', mine], ['9', other]] as const) {
    const work = await addWork(sequelize, { title: `Book ${position}`, series: [{ name: 'Saga', position }], editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId, files: [] }] }] })
    id[position] = work.get('id') as string
  }
  seriesId = (await Series.findOne({ where: { name: 'Saga' } }))!.get('id') as string
  await reader.user.update({ allLibraries: false })
  await UserLibraryGrant.create({ userId: reader.id, libraryId: mine })
  await setState(reader.id, id['1'], { status: 'finished' })
  await setState(reader.id, id['2.5'], { status: 'dnf' })
})
afterAll(() => sequelize.close())

describe('series numbering', () => {
  it('finds whole-number holes only, and none in huge or date-like numbering', () => {
    expect(seriesGaps(['1', '2.5', '5', null, 'x'])).toEqual([3, 4])
    expect(seriesGaps(['1', '3', '1024'])).toEqual([])
    expect(seriesGaps(['2024', '2026'])).toEqual([])
    expect(seriesGaps(['20240101'])).toEqual([])
    expect(seriesGaps(['500'])).toHaveLength(50)
  })

  it('says how far the person is, what is next and what is missing', async () => {
    const res = await request(app).get(`/api/v2/series/${seriesId}`).set(reader.auth)
    // 2 and 9 are in a library this person may not use: neither is missing, and nothing is said above 7.
    expect(res.body.progress).toEqual({ read: 1, total: 4, next: id['5'], gaps: [3, 4, 6] })
  })
})
