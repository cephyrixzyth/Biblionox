import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { isoWeek } from '../src/comics/pull-list.js'
import { addWork } from '../src/library/catalog.js'
import { BookRequest, ClientConnection, ComicChapter, ComicFollow, Download, Follow, Library, Series, SourceConnection, UserLibraryGrant, WantedItem, Work, WorkTag } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

// What limited accounts see of books that are followed, wanted or on their way.

const sequelize = await freshDatabase()
const app = createApp(sequelize)
const today = new Date().toISOString().slice(0, 10)
const week = isoWeek(new Date())

type Person = Awaited<ReturnType<typeof userWithToken>>
const people: Record<string, Person> = {}
const work: Record<string, string> = {}
const follow: Record<string, string> = {}
const wanted: Record<string, string> = {}
let open = ''
let closed = ''

const get = async (who: string, url: string) => (await request(app).get(`/api/v2${url}`).set(people[who].auth).expect(200)).body
const names = (list: { title?: string; name?: string }[]) => list.map((x) => x.title ?? x.name).sort()

beforeAll(async () => {
  open = (await Library.create({ name: 'Open', type: 'comics', folders: [] })).get('id') as string
  closed = (await Library.create({ name: 'Closed', type: 'comics', folders: [] })).get('id') as string

  const connectionId = (await SourceConnection.create({ name: 'Source', pluginId: 'test.source' })).get('id') as string
  const clientId = (await ClientConnection.create({ name: 'Client', pluginId: 'test.client' })).get('id') as string

  // Each series has one book that is wanted, a followed source and a chapter from this week.
  const series = async (name: string, libraryId: string, extra: { ageRating?: number; tag?: string } = {}) => {
    const w = await addWork(sequelize, { title: `${name} 1`, series: [{ name, position: '1' }] })
    const id = w.get('id') as string
    await w.update({ ageRating: extra.ageRating ?? null })
    if (extra.tag) await WorkTag.create({ workId: id, tag: extra.tag })
    work[name] = id
    const seriesId = (await Series.findOne({ where: { name } }))!.get('id') as string
    const f = await ComicFollow.create({ connectionId, catalogueId: 'c', seriesKey: name, title: name, info: { genres: extra.tag ? [extra.tag] : [] }, seriesId, libraryId, monitor: 'all', groups: {} })
    follow[name] = f.get('id') as string
    await ComicChapter.create({ followId: f.get('id'), chapterKey: `${name}-1`, name: `${name} 1`, number: 1, foundAt: new Date(), uploadedAt: new Date(), status: 'new' })
    const item = await WantedItem.create({ workId: id, format: 'comic', libraryId, status: 'wanted', releaseDate: today })
    wanted[name] = item.get('id') as string
    await Download.create({ wantedId: item.get('id'), workId: id, format: 'comic', clientId, protocol: 'torrent', title: `${name} 1`, guid: name, status: 'downloading', origin: 'auto' })
    await Follow.create({ kind: 'series', name, seriesId, libraryId })
  }
  await series('Open Plain', open)
  await series('Open Horror', open, { tag: 'horror' })
  await series('Open Mature', open, { ageRating: 18 })
  await series('Open Kids', open, { ageRating: 3 })
  await series('Closed Plain', closed)

  for (const name of ['everyone', 'shelved', 'squeamish', 'teen', 'rated']) people[name] = await userWithToken(name, 'user')
  await people.shelved.user.update({ allLibraries: false })
  await UserLibraryGrant.create({ userId: people.shelved.id, libraryId: open })
  await people.squeamish.user.update({ hiddenTags: ['horror'] })
  await people.teen.user.update({ maxAgeRating: 13 })
  await people.rated.user.update({ maxAgeRating: 13, includeUnrated: false })
})
afterAll(() => sequelize.close())

const ALL = ['Closed Plain', 'Open Horror', 'Open Kids', 'Open Mature', 'Open Plain']
const SEEN: Record<string, string[]> = {
  everyone: ALL,
  shelved: ALL.filter((n) => n !== 'Closed Plain'),
  squeamish: ALL.filter((n) => n !== 'Open Horror'),
  teen: ALL.filter((n) => n !== 'Open Mature'),
  rated: ['Open Kids']
}

describe('limits on books that are not in the library yet', () => {
  for (const [who, expected] of Object.entries(SEEN)) {
    it(`${who} sees the right series everywhere`, async () => {
      const issues = expected.map((n) => `${n} 1`)
      expect(names((await get(who, '/comics/follows')).follows)).toEqual(expected)
      const pull = await get(who, `/comics/pull-list?week=${week}`)
      expect(pull.chapters.map((c: { series: string }) => c.series).sort()).toEqual(expected)
      expect(pull.issues.map((i: { workId: string }) => i.workId).sort()).toEqual(expected.map((n) => work[n]).sort())
      expect(names((await get(who, '/acquisition/follows')).follows)).toEqual(expected)
      expect((await get(who, '/acquisition/wanted')).wanted.map((w: { id: string }) => w.id).sort()).toEqual(expected.map((n) => wanted[n]).sort())
      expect(names((await get(who, '/acquisition/downloads')).downloads)).toEqual(issues)
      expect((await get(who, `/acquisition/calendar?from=${today}&to=${today}`)).entries).toHaveLength(expected.length)
    })
  }

  it('the private iCal address has the same limits, and stops with the account', async () => {
    const link = (await request(app).post('/api/v2/acquisition/calendar/link').set(people.teen.auth).send({})).body
    const token = /token=([^&"]+)/.exec(JSON.stringify(link))![1]
    const ics = await request(app).get(`/api/v2/acquisition/calendar.ics?token=${token}`).expect(200)
    expect(ics.text).toContain('Open Plain 1')
    expect(ics.text).not.toContain('Open Mature 1')
    await people.teen.user.update({ disabled: true })
    await request(app).get(`/api/v2/acquisition/calendar.ics?token=${token}`).expect(404)
    await people.teen.user.update({ disabled: false })
  })

  it('a hidden series can’t be opened, changed or have its chapters queued by id', async () => {
    const auth = people.squeamish.auth
    await request(app).get(`/api/v2/comics/follows/${follow['Open Horror']}`).set(auth).expect(400)
    await request(app).get(`/api/v2/comics/follows/${follow['Open Plain']}`).set(auth).expect(200)
    const hidden = (await ComicChapter.findOne({ where: { followId: follow['Open Horror'] } }))!
    await request(app).post('/api/v2/comics/chapters/ignore').set(auth).send({ ids: [hidden.get('id')] })
    await hidden.reload()
    expect(hidden.get('status')).toBe('new')
    await request(app).delete(`/api/v2/acquisition/wanted/${wanted['Open Horror']}`).set(auth).expect(404)
    expect(await WantedItem.findByPk(wanted['Open Horror'])).not.toBeNull()
  })

  it('a chapter filed as a hidden book is left out of a series that shows', async () => {
    const chapter = await ComicChapter.create({ followId: follow['Open Plain'], chapterKey: 'special', name: 'Special', number: 2, foundAt: new Date(), status: 'downloaded', workId: work['Open Horror'] })
    const keys = async (who: string) => (await get(who, `/comics/follows/${follow['Open Plain']}`)).chapters.map((c: { name: string }) => c.name)
    expect(await keys('everyone')).toContain('Special')
    expect(await keys('squeamish')).toEqual(['Open Plain 1'])
    await chapter.destroy()
  })

  it('a person’s own request shows whatever library it goes to', async () => {
    const r = await BookRequest.create({ userId: people.shelved.id, workId: work['Closed Plain'], title: 'Closed Plain 1', format: 'comic', status: 'approved' })
    await WantedItem.update({ requestId: r.get('id') }, { where: { id: wanted['Closed Plain'] } })
    expect((await get('shelved', '/acquisition/wanted')).wanted.map((w: { id: string }) => w.id)).toContain(wanted['Closed Plain'])
    await WantedItem.update({ requestId: null }, { where: { id: wanted['Closed Plain'] } })
  })

  it('refuses a library the person was not given', async () => {
    const res = await request(app).post('/api/v2/acquisition/wanted').set(people.shelved.auth).send({ workId: work['Open Plain'], format: 'comic', libraryId: closed })
    expect(res.status).toBe(400)
    expect(res.body.error).toContain('library')
    expect(await Work.count()).toBe(ALL.length)
  })
})
