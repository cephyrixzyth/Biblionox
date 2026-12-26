import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { Edition, Holding, Library, Read, Series, User, UserLibraryGrant, Work, WorkSeries } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Awaited<ReturnType<typeof freshDatabase>>
let app: ReturnType<typeof createApp>
let auth: Record<string, string>
let limited: Record<string, string>
const ids: Record<string, string> = {}
const holdings: Record<string, string> = {}

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize)
  const open = (await Library.create({ name: 'Books', type: 'books', folders: ['/books'] })).get('id') as string
  const shut = (await Library.create({ name: 'Grown-ups', type: 'books', folders: ['/grown'] })).get('id') as string
  const saga = (await Series.create({ name: 'Saga', sortName: 'Saga', kind: 'series' })).get('id') as string
  const add = async (title: string, position: string, format: 'ebook' | 'audiobook' = 'audiobook', libraryId = open) => {
    const file = format === 'audiobook' ? { path: `/books/${title}.m4b`, mime: 'audio/mp4', durationSec: 600 } : { path: `/books/${title}.epub`, mime: 'application/epub+zip' }
    const w = (await addWork(sequelize, { title, editions: [{ format, holdings: [{ kind: 'local', libraryId, files: [file] }] }] })) as Work
    ids[title] = w.get('id') as string
    holdings[title] = (await Holding.findOne({ include: [{ model: Edition, as: 'edition', where: { workId: ids[title] } }] }))!.get('id') as string
    await WorkSeries.create({ workId: ids[title], seriesId: saga, position })
  }
  await add('One', '1')
  await add('One and a Half', '1.5', 'ebook')
  await add('Two', '2')
  await add('Three', '3', 'audiobook', shut)
  await add('Four', '4', 'ebook')
  await add('Five', '5')
  auth = (await userWithToken('listener', 'user')).auth
  limited = (await userWithToken('young', 'user')).auth
  const young = (await User.findOne({ where: { username: 'young' } }))!
  await young.update({ allLibraries: false })
  await UserLibraryGrant.create({ userId: young.get('id'), libraryId: open })
})
afterAll(() => sequelize.close())

const next = async (title: string, who = auth) => (await request(app).get(`/api/v2/listening/next-in-series/${ids[title]}`).set(who).expect(200)).body.next

describe('the next book in a series', () => {
  it('offers the next audiobook, passing over a half-numbered extra with none', async () => {
    expect(await next('One')).toMatchObject({ workId: ids.Two, holdingId: holdings.Two, seriesName: 'Saga', position: '2', work: { title: 'Two' } })
  })

  it('does not skip past a book of the story that cannot be played', async () => {
    expect(await next('Three')).toBeNull()
  })

  it('only offers books the person may see', async () => {
    expect((await next('Two')).workId).toBe(ids.Three)
    // Three is in a library they don't have, so it is as if it were not there; Four stops the search.
    expect(await next('Two', limited)).toBeNull()
    expect(await next('Three', limited)).toBeNull()
  })

  it('leaves out books already finished', async () => {
    const listener = (await User.findOne({ where: { username: 'listener' } }))!
    await Read.create({ userId: listener.get('id'), workId: ids.Two, outcome: 'finished', startedAt: new Date(), finishedAt: new Date() })
    expect((await next('One')).workId).toBe(ids.Three)
  })

  it('has nothing after the last one, or for an unknown id', async () => {
    expect(await next('Five')).toBeNull()
    expect((await request(app).get('/api/v2/listening/next-in-series/nope').set(auth)).body.next).toBeNull()
  })
})
