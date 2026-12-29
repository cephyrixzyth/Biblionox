import request from 'supertest'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { Annotation, Edition, Holding, Library, Work, WorkUserState } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

const sequelize = await freshDatabase()
const app = createApp(sequelize)
afterAll(() => sequelize.close())
type Person = Awaited<ReturnType<typeof userWithToken>>
let ada: Person, ben: Person, cat: Person
let workId = ''
let holdingId = ''
let n = 0
const mark = (who: Person, text: string, extra = {}) =>
  Annotation.create({ userId: who.id, workId, holdingId, kind: 'highlight', text, note: 'My secret thought', locator: `epubcfi(/6/${++n})`, source: 'web', externalKey: `k${n}`, ...extra })
const see = (who: Person) => request(app).get(`/api/v2/social/holdings/${holdingId}/passages`).set(who.auth)
const share = (who: Person, body: object) => request(app).patch('/api/v2/social').set(who.auth).send(body)

beforeAll(async () => {
  const lib = await Library.create({ name: 'Books', type: 'books', folders: ['/b'] })
  const work = await addWork(sequelize, { title: 'Tide', editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId: lib.get('id') as string, files: [{ path: '/b/t.epub' }] }] }] })
  workId = work.get('id') as string
  holdingId = (await Holding.findOne({ include: [{ model: Edition, as: 'edition', where: { workId } }] }))!.get('id') as string
  ada = await userWithToken('ada', 'user')
  ben = await userWithToken('ben', 'user')
  cat = await userWithToken('cat', 'user')
  await mark(ada, 'The sea keeps its own time.')
  await mark(ada, 'A lamp in the window')
  await mark(ben, 'the sea  keeps its own time')
  await mark(ben, 'Gone', { deletedAt: new Date() })
  await mark(ben, 'Only a page', { kind: 'bookmark' })
})

it('shows nobody’s passages until they choose to', async () => {
  await share(ada, { share: true }).expect(200)
  expect((await see(cat).expect(200)).body.passages).toEqual([])
  expect((await share(ada, { shareHighlights: true }).expect(200)).body).toMatchObject({ share: true, shareHighlights: true })
  expect((await see(cat)).body.passages.map((p: { text: string }) => p.text)).toEqual(['The sea keeps its own time.', 'A lamp in the window'])
})

it('counts the same passage once, with who marked it, and never a note', async () => {
  await share(ben, { share: true, shareHighlights: true }).expect(200)
  const { body } = await see(cat)
  expect(body.passages[0]).toMatchObject({ text: 'The sea keeps its own time.', people: ['ada', 'ben'], locator: 'epubcfi(/6/1)' })
  expect(body.passages).toHaveLength(2)
  expect(JSON.stringify(body)).not.toContain('secret')
  // One's own are already on the page.
  expect((await see(ada)).body.passages).toMatchObject([{ people: ['ben'] }])
})

it('stops with sharing, a private book, or a book out of reach', async () => {
  await WorkUserState.create({ userId: ben.id, workId, private: true })
  expect((await see(cat)).body.passages[0].people).toEqual(['ada'])
  await share(ada, { share: false }).expect(200)
  expect((await see(cat)).body.passages).toEqual([])
  await Work.update({ ageRating: 18 }, { where: { id: workId } })
  await cat.user.update({ maxAgeRating: 12 })
  await see(cat).expect(404)
})
