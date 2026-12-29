import request from 'supertest'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { mergeWorks } from '../src/housekeeping/duplicates.js'
import { addWork } from '../src/library/catalog.js'
import { ReadingGroupPick, SocialProfile, Work, WorkUserState } from '../src/model/index.js'
import { forgetPerson } from '../src/social/together.js'
import { freshDatabase, userWithToken } from './helpers.js'

const sequelize = await freshDatabase()
const app = createApp(sequelize)
afterAll(() => sequelize.close())
type Person = Awaited<ReturnType<typeof userWithToken>>
let ada: Person, ben: Person, cat: Person, kid: Person
const ids: Record<string, string> = {}
const call = (who: Person, method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, body?: object) => request(app)[method](`/api/v2/social${path}`).set(who.auth).send(body)
beforeAll(async () => {
  for (const t of ['Tide', 'Ember', 'Quarry', 'Willow', 'Adults Only']) ids[t] = (await addWork(sequelize, { title: t })).get('id') as string
  await Work.update({ ageRating: 6 }, { where: {} })
  await Work.update({ ageRating: 18 }, { where: { id: ids['Adults Only'] } })
  ada = await userWithToken('ada', 'user')
  ben = await userWithToken('ben', 'user')
  cat = await userWithToken('cat', 'user')
  kid = await userWithToken('kid', 'user')
  await kid.user.update({ maxAgeRating: 12, includeUnrated: false })
})

const rate = (who: Person, title: string, rating: number, extra = {}) => WorkUserState.create({ userId: who.id, workId: ids[title], rating, ...extra })

it('compares two tastes, from books both rated, when both share', async () => {
  await rate(ada, 'Tide', 5)
  await rate(ada, 'Ember', 4)
  await rate(ada, 'Quarry', 2)
  await rate(ben, 'Tide', 5)
  await rate(ben, 'Ember', 2)
  await rate(ben, 'Willow', 5)
  await rate(ben, 'Adults Only', 5)
  await call(ada, 'get', `/people/${ben.id}/taste`).expect(403)
  await SocialProfile.create({ userId: ada.id, share: true })
  await call(ada, 'get', `/people/${ben.id}/taste`).expect(404)
  await SocialProfile.create({ userId: ben.id, share: true })
  const { body } = await call(ada, 'get', `/people/${ben.id}/taste`).expect(200)
  expect(body.shared).toBe(2)
  // 0 and 2 stars apart, of the 4.75 that two ratings can be.
  expect(body.match).toBe(79)
  expect(body.agree.map((b: { work: { title: string } }) => b.work.title)).toEqual(['Tide'])
  expect(body.differ).toMatchObject([{ work: { title: 'Ember' }, mine: 4, theirs: 2 }])
  expect(body.theirFavourites.map((b: { title: string }) => b.title).sort()).toEqual(['Adults Only', 'Willow'])
})

it('leaves private books and books you may not see out of it', async () => {
  await SocialProfile.create({ userId: kid.id, share: true })
  await WorkUserState.update({ private: true }, { where: { userId: ben.id, workId: ids.Willow } })
  const { body } = await call(kid, 'get', `/people/${ben.id}/taste`).expect(200)
  expect(body).toMatchObject({ shared: 0, match: null })
  expect(body.theirFavourites.map((b: { title: string }) => b.title)).toEqual(['Tide'])
})

let group: string
it('plans the next meeting, and tells the others', async () => {
  group = (await call(ada, 'post', '/together', { workId: ids.Tide, name: 'Tuesdays', userIds: [ben.id, kid.id] }).expect(201)).body.id
  await call(ben, 'patch', `/together/${group}/plan`, { meetAt: '2027-02-02T19:00:00Z' }).expect(400)
  await call(ben, 'post', `/together/${group}/join`).expect(200)
  const set = await call(ben, 'patch', `/together/${group}/plan`, { meetAt: '2027-02-02T19:00:00Z', meetPlace: ' The blue café ', readTo: 0.5 }).expect(200)
  expect(set.body.plan).toEqual({ meetAt: '2027-02-02T19:00:00.000Z', meetPlace: 'The blue café', readTo: 0.5 })
  const inbox = (await request(app).get('/api/v2/notifications').set(ada.auth)).body
  expect(JSON.stringify(inbox)).toContain('Tuesdays')
  await call(ben, 'patch', `/together/${group}/plan`, { meetAt: 'soon' }).expect(400)
  await call(ben, 'patch', `/together/${group}/plan`, { readTo: 2 }).expect(400)
  const cleared = await call(ada, 'patch', `/together/${group}/plan`, { meetAt: null, meetPlace: null, readTo: null }).expect(200)
  expect(cleared.body.plan).toBeNull()
  await call(cat, 'patch', `/together/${group}/plan`, { readTo: 0.5 }).expect(404)
})

it('votes on the next book', async () => {
  const add = (who: Person, title: string) => call(who, 'post', `/together/${group}/picks`, { workId: ids[title] })
  await add(ada, 'Ember').expect(201)
  await add(ben, 'Willow').expect(201)
  await add(ben, 'Willow').expect(201)
  await add(ada, 'Adults Only').expect(201)
  await call(kid, 'post', `/together/${group}/join`).expect(200)
  await add(kid, 'Adults Only').expect(404)
  let picks = (await call(ada, 'get', `/together/${group}`)).body.picks
  expect(picks).toHaveLength(3)
  // Putting a book up counts as a vote for it.
  const willow = picks.find((p: { work: { title: string } }) => p.work.title === 'Willow')
  expect(willow).toMatchObject({ votes: 1, voted: false, by: 'ben' })
  picks = (await call(ada, 'put', `/together/picks/${willow.id}/vote`, { vote: true }).expect(200)).body.picks
  expect(picks[0]).toMatchObject({ votes: 2, voted: true, voters: ['ada', 'ben'], work: { title: 'Willow' } })
  picks = (await call(ada, 'put', `/together/picks/${willow.id}/vote`, { vote: false }).expect(200)).body.picks
  expect(picks.find((p: { id: string }) => p.id === willow.id).votes).toBe(1)
  // The child sees no trace of the book for adults.
  expect((await call(kid, 'get', `/together/${group}`)).body.picks.map((p: { work: { title: string } }) => p.work.title).sort()).toEqual(['Ember', 'Willow'])
  await call(cat, 'put', `/together/picks/${willow.id}/vote`, { vote: true }).expect(404)
  await call(ada, 'delete', `/together/picks/${willow.id}`).expect(404)
})

it('goes on with a book from the vote, with the same people', async () => {
  const picks = (await call(ben, 'get', `/together/${group}`)).body.picks
  const willow = picks.find((p: { work: { title: string } }) => p.work.title === 'Willow').id
  const next = await call(ben, 'post', `/together/picks/${willow}/start`).expect(201)
  expect(next.body).toMatchObject({ name: 'Tuesdays', work: { title: 'Willow' }, picks: [{ work: { title: 'Adults Only' } }, { work: { title: 'Ember' } }].map((p) => expect.objectContaining({ work: expect.objectContaining(p.work) })) })
  expect(next.body.members.map((m: { username: string }) => m.username).sort()).toEqual(['ada', 'ben', 'kid'])
  expect((await call(ben, 'get', `/together/${group}`)).body.picks).toEqual([])
  group = next.body.id
})

it('keeps one pick for books merged into one, and none of the votes of someone who left', async () => {
  await mergeWorks(sequelize, ids['Adults Only'], [ids.Ember])
  expect(await ReadingGroupPick.count({ where: { groupId: group } })).toBe(1)
  await forgetPerson(ada.id)
  const { picks } = (await call(ben, 'get', `/together/${group}`)).body
  expect(picks).toHaveLength(1)
  expect(picks[0].voters).not.toContain('ada')
})
