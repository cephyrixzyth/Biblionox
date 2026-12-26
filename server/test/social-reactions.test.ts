import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { recordProgress } from '../src/library/progress.js'
import { Edition, Holding, Library, Notification, SocialComment, SocialFollow, SocialLike, Work } from '../src/model/index.js'
import { evaluate } from '../src/social/achievements.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
const ids: Record<string, string> = {}
type Person = Awaited<ReturnType<typeof userWithToken>>
let ada: Person
let ben: Person
let cy: Person
let kid: Person
let admin: Person

interface Line {
  id: string
  kind: string
  username: string
  work?: { title: string }
  likes: number
  liked: boolean
  likedBy: string[]
  comments: number
}

const api = (who: Person) => ({
  get: (path: string) => request(app).get(`/api/v2${path}`).set(who.auth),
  post: (path: string, body: object = {}) => request(app).post(`/api/v2${path}`).set(who.auth).send(body),
  patch: (path: string, body: object) => request(app).patch(`/api/v2${path}`).set(who.auth).send(body),
  put: (path: string, body: object = {}) => request(app).put(`/api/v2${path}`).set(who.auth).send(body),
  delete: (path: string) => request(app).delete(`/api/v2${path}`).set(who.auth)
})
const feedOf = async (who: Person, query = '') => (await api(who).get(`/social/feed${query}`).expect(200)).body.items as Line[]
const line = async (who: Person, title: string, kind = 'started') => (await feedOf(who)).find((i) => i.kind === kind && i.work?.title === title)
const at = (item: { id: string }, rest = '') => `/social/feed/${encodeURIComponent(item.id)}${rest}`
const told = (who: Person, event: string) => Notification.count({ where: { userId: who.id, event } })

async function holdingOf(title: string) {
  const h = await Holding.findOne({ include: [{ model: Edition, as: 'edition', where: { workId: ids[title] } }] })
  return h!.get('id') as string
}

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize)
  const lib = await Library.create({ name: 'Books', type: 'books', folders: ['/books'] })
  for (const title of ['Orbit Notes', 'Harbor Signal', 'Grown-up Matters']) {
    const w = await addWork(sequelize, {
      title,
      contributors: [{ name: 'Ada Example', role: 'author' }],
      editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId: lib.get('id') as string, files: [{ path: `/books/${title}.bin` }] }] }]
    })
    ids[title] = (w as Work).get('id') as string
  }
  await Work.update({ ageRating: 18 }, { where: { id: ids['Grown-up Matters'] } })
  await Work.update({ ageRating: 6 }, { where: { id: [ids['Orbit Notes'], ids['Harbor Signal']] } })
  admin = await userWithToken('admin', 'admin')
  ada = await userWithToken('ada', 'user')
  ben = await userWithToken('ben', 'user')
  cy = await userWithToken('cy', 'user')
  kid = await userWithToken('kid', 'user')
  await kid.user.update({ maxAgeRating: 12, includeUnrated: false })
  await api(ada).patch('/social', { share: true }).expect(200)
  await recordProgress({ userId: ada.id, holdingId: await holdingOf('Orbit Notes'), fraction: 0.1, at: new Date('2026-06-01T10:00:00Z') })
  await recordProgress({ userId: ada.id, holdingId: await holdingOf('Harbor Signal'), fraction: 0.1, at: new Date('2026-06-02T10:00:00Z') })
  await recordProgress({ userId: ada.id, holdingId: await holdingOf('Grown-up Matters'), fraction: 0.1, at: new Date('2026-06-03T10:00:00Z') })
})
afterAll(() => sequelize.close())

describe('likes', () => {
  it('count once per person, name who liked, and tell the owner once', async () => {
    const item = (await line(ben, 'Orbit Notes'))!
    expect(item).toMatchObject({ likes: 0, liked: false, likedBy: [], comments: 0 })
    expect((await api(ben).put(at(item, '/like')).expect(200)).body).toMatchObject({ likes: 1, liked: true })
    await api(ben).put(at(item, '/like')).expect(200)
    await api(cy).put(at(item, '/like')).expect(200)
    expect(await line(ada, 'Orbit Notes')).toMatchObject({ likes: 2, liked: false, likedBy: ['ben', 'cy'] })
    expect(await line(ben, 'Orbit Notes')).toMatchObject({ likes: 2, liked: true, likedBy: ['cy'] })
    expect(await told(ada, 'social.like')).toBe(2)

    await api(cy).delete(at(item, '/like')).expect(204)
    expect(await line(ben, 'Orbit Notes')).toMatchObject({ likes: 1, likedBy: [] })
  })

  it("doesn't tell a person about a like on their own line", async () => {
    const item = (await line(ada, 'Harbor Signal'))!
    const before = await told(ada, 'social.like')
    await api(ada).put(at(item, '/like')).expect(200)
    expect(await told(ada, 'social.like')).toBe(before)
    await api(ada).delete(at(item, '/like')).expect(204)
  })
})

describe('comments', () => {
  it('are listed oldest first, counted on the line, and tell the owner', async () => {
    const item = (await line(ben, 'Orbit Notes'))!
    const first = (await api(ben).post(at(item, '/comments'), { text: '  How is it so far?  ' }).expect(201)).body
    expect(first).toMatchObject({ username: 'ben', mine: true, text: 'How is it so far?', canRemove: true })
    await api(ada).post(at(item, '/comments'), { text: 'Slow start, good middle.' }).expect(201)
    expect(await told(ada, 'social.comment')).toBe(1)
    expect(await told(ben, 'social.comment')).toBe(0)

    const seen = (await api(cy).get(at(item, '/comments')).expect(200)).body.comments
    expect(seen.map((c: { username: string }) => c.username)).toEqual(['ben', 'ada'])
    expect(seen.every((c: { canRemove: boolean }) => !c.canRemove)).toBe(true)
    expect(await line(cy, 'Orbit Notes')).toMatchObject({ comments: 2 })
  })

  it('refuses an empty or oversized comment', async () => {
    const item = (await line(ben, 'Orbit Notes'))!
    await api(ben).post(at(item, '/comments'), { text: '   ' }).expect(400)
    await api(ben).post(at(item, '/comments'), { text: 'x'.repeat(2001) }).expect(400)
    await api(ben).post(at(item, '/comments'), {}).expect(400)
  })

  it('can be changed by its writer only, and says so', async () => {
    const item = (await line(ben, 'Orbit Notes'))!
    const mine = (await api(ben).post(at(item, '/comments'), { text: 'Frist!' }).expect(201)).body
    expect(mine.editedAt).toBeNull()
    const before = await told(ada, 'social.comment')
    expect((await api(ben).patch(`/social/comments/${mine.id}`, { text: ' First! ' }).expect(200)).body).toMatchObject({ text: 'First!', mine: true, at: mine.at, editedAt: expect.any(String) })
    expect(await told(ada, 'social.comment')).toBe(before)
    for (const who of [ada, admin, cy]) await api(who).patch(`/social/comments/${mine.id}`, { text: 'Not yours' }).expect(404)
    await api(ben).patch(`/social/comments/${mine.id}`, { text: '' }).expect(400)
    expect((await api(cy).get(at(item, '/comments'))).body.comments.find((c: { id: string }) => c.id === mine.id)).toMatchObject({ text: 'First!', editedAt: expect.any(String) })
    await api(ada).patch('/social', { share: false }).expect(200)
    await api(ben).patch(`/social/comments/${mine.id}`, { text: 'Hidden now' }).expect(404)
    await api(ada).patch('/social', { share: true }).expect(200)
    await api(ben).delete(`/social/comments/${mine.id}`).expect(204)
  })

  it('can be answered, with answers under the comment they are for and its writer told', async () => {
    const item = (await line(cy, 'Orbit Notes'))!
    const say = async (who: Person, text: string, replyTo?: string) => (await api(who).post(at(item, '/comments'), { text, replyTo }).expect(201)).body
    const list = async () => (await api(cy).get(at(item, '/comments')).expect(200)).body.comments as { id: string; text: string; replyTo: { username: string; mine: boolean } | null }[]
    const before = { ada: await told(ada, 'social.comment'), ben: await told(ben, 'social.comment'), cy: await told(cy, 'social.comment') }
    const first = await say(ben, 'Which edition?')
    const later = await say(cy, 'Unrelated.')
    const answer = await say(ada, 'The old one.', first.id)
    expect(answer.replyTo).toEqual({ id: first.id, username: 'ben', mine: false })
    const deeper = await say(cy, 'Mine too.', answer.id)
    // Answers sit under the comment that started it, before anything said later.
    expect((await list()).slice(-4).map((c) => c.text)).toEqual(['Which edition?', 'The old one.', 'Mine too.', 'Unrelated.'])
    // Ada hears of Ben's and Cy's comments on her activity, and once of Cy's answer to her; Ben of Ada's answer.
    expect(await told(ada, 'social.comment')).toBe(before.ada + 3)
    expect(await told(ben, 'social.comment')).toBe(before.ben + 1)
    expect(await told(cy, 'social.comment')).toBe(before.cy)
    // With the middle one gone, its answers stay in the thread.
    await api(ada).delete(`/social/comments/${answer.id}`).expect(204)
    expect((await list()).slice(-3).map((c) => [c.text, c.replyTo?.username ?? null])).toEqual([['Which edition?', null], ['Mine too.', 'ben'], ['Unrelated.', null]])
    for (const id of ['nonsense', item.id]) await api(cy).post(at(item, '/comments'), { text: 'Hm', replyTo: id }).expect(400)
    for (const id of [first.id, deeper.id, later.id]) await api(admin).delete(`/social/comments/${id}`).expect(204)
    await api(cy).post(at(item, '/comments'), { text: 'Too late', replyTo: first.id }).expect(400)
  })

  it('can be removed by its writer, the owner of the line or an admin, and nobody else', async () => {
    const item = (await line(ben, 'Orbit Notes'))!
    const mk = async (who: Person) => (await api(who).post(at(item, '/comments'), { text: 'Temporary.' }).expect(201)).body.id as string
    const one = await mk(ben)
    await api(cy).delete(`/social/comments/${one}`).expect(404)
    await api(ben).delete(`/social/comments/${one}`).expect(204)
    await api(ada).delete(`/social/comments/${await mk(ben)}`).expect(204)
    await api(admin).delete(`/social/comments/${await mk(ben)}`).expect(204)
    expect((await api(ada).get(at(item, '/comments'))).body.comments.every((c: { canRemove: boolean }) => c.canRemove)).toBe(true)
    expect(await line(ben, 'Orbit Notes')).toMatchObject({ comments: 2 })
  })
})

describe('the privacy rules', () => {
  const shut = async (who: Person, item: { id: string }) => {
    await api(who).put(at(item, '/like')).expect(404)
    await api(who).get(at(item, '/comments')).expect(404)
    await api(who).post(at(item, '/comments'), { text: 'Hello?' }).expect(404)
  }

  it('shut a line whose book the person may not see, the same as one that never existed', async () => {
    const item = (await line(ben, 'Grown-up Matters'))!
    await api(ben).post(at(item, '/comments'), { text: 'Grown-up talk.' }).expect(201)
    expect(await line(kid, 'Grown-up Matters')).toBeUndefined()
    await shut(kid, item)
    await shut(kid, { id: 'started:00000000-0000-4000-8000-000000000000' })
    await shut(kid, { id: 'nonsense' })
    await shut(kid, { id: `achievements:${ada.id}:12` })
    // A time no calendar holds, and one no database does.
    await shut(ben, { id: `achievements:${ada.id}:9999999999999999` })
    await shut(ben, { id: `achievements:${ada.id}:999999999999999` })
  })

  it('shut a line when its book is made private, and open it again with what was there', async () => {
    const item = (await line(ben, 'Harbor Signal'))!
    await api(ben).put(at(item, '/like')).expect(200)
    await api(ada).patch(`/journal/works/${ids['Harbor Signal']}`, { private: true }).expect(200)
    await shut(ben, item)
    await api(ada).patch(`/journal/works/${ids['Harbor Signal']}`, { private: false }).expect(200)
    expect(await line(ben, 'Harbor Signal')).toMatchObject({ likes: 1, liked: true })
  })

  it('shut everything of a person who stops sharing', async () => {
    const item = (await line(ben, 'Orbit Notes'))!
    await api(ada).patch('/social', { share: false }).expect(200)
    await shut(ben, item)
    // Their own comment can still be taken back while the line is hidden.
    const mine = await SocialComment.findOne({ where: { userId: ben.id, itemKey: item.id } })
    await api(ben).delete(`/social/comments/${mine!.get('id')}`).expect(204)
    await api(ada).patch('/social', { share: true }).expect(200)
    expect(await line(ben, 'Orbit Notes')).toMatchObject({ comments: 1 })
  })

  it('work on ratings and achievements too', async () => {
    await api(ada).patch(`/journal/works/${ids['Orbit Notes']}`, { rating: 4 }).expect(200)
    await recordProgress({ userId: ada.id, holdingId: await holdingOf('Orbit Notes'), fraction: 1, finished: true, at: new Date('2026-06-05T10:00:00Z') })
    await evaluate(ada.id, 'UTC')
    const items = await feedOf(ben)
    for (const kind of ['rated', 'finished', 'achievements']) {
      const item = items.find((i) => i.kind === kind)!
      expect(item, kind).toBeTruthy()
      expect((await api(ben).put(at(item, '/like')).expect(200)).body.likes).toBe(1)
      await api(ben).post(at(item, '/comments'), { text: 'Well done.' }).expect(201)
    }
  })

  it('are shut in kids mode, to guests, and when sharing is off for the server', async () => {
    const item = (await line(ben, 'Orbit Notes'))!
    await ben.user.update({ kidsMode: true })
    await api(ben).put(at(item, '/like')).expect(403)
    await api(ben).delete(at(item, '/like')).expect(403)
    await api(ben).get(at(item, '/comments')).expect(403)
    await api(ben).post(at(item, '/comments'), { text: 'Hi' }).expect(403)
    await api(ben).get('/social/following').expect(403)
    await api(ben).put(`/social/following/${ada.id}`).expect(403)
    await ben.user.update({ kidsMode: false })

    const guest = await userWithToken('visitor', 'guest')
    await api(guest).put(at(item, '/like')).expect(403)
    await api(guest).post(at(item, '/comments'), { text: 'Hi' }).expect(403)
    await api(guest).put(`/social/following/${ada.id}`).expect(403)

    await api(admin).put('/admin/social', { enabled: false }).expect(200)
    await api(ben).put(at(item, '/like')).expect(403)
    await api(ben).get('/social/following').expect(403)
    await api(admin).put('/admin/social', { enabled: true }).expect(200)
  })
})

describe('following', () => {
  it('narrows the activity list to chosen people and shows who follows whom', async () => {
    await api(cy).patch('/social', { share: true }).expect(200)
    await recordProgress({ userId: cy.id, holdingId: await holdingOf('Harbor Signal'), fraction: 0.4, at: new Date('2026-06-06T10:00:00Z') })
    expect(new Set((await feedOf(ben)).map((i) => i.username))).toEqual(new Set(['ada', 'cy']))
    expect(await feedOf(ben, '?only=following')).toEqual([])

    await api(ben).put(`/social/following/${cy.id}`).expect(204)
    await api(ben).put(`/social/following/${cy.id}`).expect(204)
    expect(await SocialFollow.count()).toBe(1)
    expect(await told(cy, 'social.follow')).toBe(1)
    expect(new Set((await feedOf(ben, '?only=following')).map((i) => i.username))).toEqual(new Set(['cy']))

    const mine = (await api(ben).get('/social/following').expect(200)).body.people as { username: string; following: boolean; followsYou: boolean }[]
    expect(mine.find((p) => p.username === 'cy')).toMatchObject({ following: true, followsYou: false })
    expect(mine.some((p) => p.username === 'ben')).toBe(false)
    const theirs = (await api(cy).get('/social/following').expect(200)).body.people as typeof mine
    expect(theirs.find((p) => p.username === 'ben')).toMatchObject({ following: false, followsYou: true })
  })

  it('shows no more than the list already would', async () => {
    await api(kid).put(`/social/following/${ada.id}`).expect(204)
    const seen = await feedOf(kid, '?only=following')
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.some((i) => i.work?.title === 'Grown-up Matters')).toBe(false)
    // Following someone who doesn't share shows nothing of theirs.
    await api(ada).put(`/social/following/${ben.id}`).expect(204)
    expect(await feedOf(ada, '?only=following')).toEqual([])
  })

  it('tells followers once when the person finishes a book, by the same rules', async () => {
    const finish = async (who: Person, title: string, when = new Date()) => {
      await recordProgress({ userId: who.id, holdingId: await holdingOf(title), fraction: 1, finished: true, at: when })
      await new Promise((r) => setTimeout(r, 150))
    }
    await api(cy).put(`/social/following/${ada.id}`).expect(204)
    await api(kid).put(`/social/following/${ada.id}`).expect(204)
    // She reads it again.
    await recordProgress({ userId: ada.id, holdingId: await holdingOf('Orbit Notes'), fraction: 0.2, at: new Date(Date.now() - 3_600_000) })
    await finish(ada, 'Orbit Notes')
    await finish(ada, 'Orbit Notes')
    await vi.waitFor(async () => expect(await told(cy, 'social.finished')).toBe(1), 5000)
    expect((await Notification.findOne({ where: { userId: cy.id, event: 'social.finished' } }))!.get('title')).toBe('ada finished Orbit Notes')
    expect(await told(kid, 'social.finished')).toBe(1)
    expect(await told(ada, 'social.finished')).toBe(0)
    expect(await told(admin, 'social.finished')).toBe(0)
    // The adults-only book isn't named to the child.
    await finish(ada, 'Grown-up Matters')
    await vi.waitFor(async () => expect(await told(cy, 'social.finished')).toBe(2), 5000)
    expect(await told(kid, 'social.finished')).toBe(1)
    // A book kept private, and one finished long ago on a device that only now synced, are not news.
    await api(ada).patch(`/journal/works/${ids['Harbor Signal']}`, { private: true }).expect(200)
    await finish(ada, 'Harbor Signal')
    await api(cy).put(`/social/following/${ben.id}`).expect(204)
    await api(ben).patch('/social', { share: true }).expect(200)
    await finish(ben, 'Orbit Notes', new Date(Date.now() - 10 * 86_400_000))
    expect(await told(cy, 'social.finished')).toBe(2)
  })

  it('refuses yourself and strangers, and can be undone', async () => {
    await api(ben).put(`/social/following/${ben.id}`).expect(400)
    await api(ben).put('/social/following/00000000-0000-4000-8000-000000000000').expect(404)
    await api(ben).put('/social/following/nobody').expect(404)
    await api(ben).delete(`/social/following/${cy.id}`).expect(204)
    expect(await feedOf(ben, '?only=following')).toEqual([])
  })
})

describe('a deleted account', () => {
  it("takes its likes, comments and follows with it, and those on its lines", async () => {
    await api(ben).put(`/social/following/${ada.id}`).expect(204)
    expect(await SocialLike.count({ where: { ownerId: ada.id } })).toBeGreaterThan(0)
    expect(await SocialComment.count({ where: { ownerId: ada.id } })).toBeGreaterThan(0)
    await api(admin).delete(`/admin/users/${ada.id}`).expect(204)
    expect(await SocialLike.count({ where: { ownerId: ada.id } })).toBe(0)
    expect(await SocialComment.count({ where: { ownerId: ada.id } })).toBe(0)
    expect(await SocialFollow.count({ where: { followeeId: ada.id } })).toBe(0)
    expect(await SocialFollow.count({ where: { followerId: ada.id } })).toBe(0)
    expect(await SocialComment.count({ where: { userId: ada.id } })).toBe(0)
  })
})
