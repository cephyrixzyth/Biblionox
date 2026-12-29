import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { recordProgress } from '../src/library/progress.js'
import { Achievement, Edition, Holding, Library, Notification, ReadingGroup, Recommendation, User, Work } from '../src/model/index.js'
import { evaluate, evaluateRecentReaders, tally } from '../src/social/achievements.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
const ids: Record<string, string> = {}
type Person = Awaited<ReturnType<typeof userWithToken>>
let ada: Person
let ben: Person
let kid: Person
let admin: Person

async function holdingOf(title: string) {
  const h = await Holding.findOne({ include: [{ model: Edition, as: 'edition', where: { workId: ids[title] } }] })
  return h!.get('id') as string
}
const at = (iso: string) => new Date(iso)
const api = (who: Person) => ({
  get: (path: string) => request(app).get(`/api/v2${path}`).set(who.auth),
  post: (path: string, body: object = {}) => request(app).post(`/api/v2${path}`).set(who.auth).send(body),
  patch: (path: string, body: object) => request(app).patch(`/api/v2${path}`).set(who.auth).send(body),
  put: (path: string, body: object) => request(app).put(`/api/v2${path}`).set(who.auth).send(body),
  delete: (path: string) => request(app).delete(`/api/v2${path}`).set(who.auth)
})
const feedOf = async (who: Person) => ((await api(who).get('/social/feed').expect(200)).body.items as { kind: string; username: string; work?: { title: string }; achievements?: string[]; review?: string }[])

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize)
  const lib = await Library.create({ name: 'Books', type: 'books', folders: ['/books'] })
  const libraryId = lib.get('id') as string
  const book = async (title: string, format: 'ebook' | 'audiobook' | 'comic') => {
    const w = await addWork(sequelize, {
      title,
      contributors: [{ name: 'Ada Example', role: 'author' }],
      editions: [{ format, holdings: [{ kind: 'local', libraryId, files: [{ path: `/books/${title}.bin` }] }] }]
    })
    ids[title] = (w as Work).get('id') as string
  }
  await book('Orbit Notes', 'ebook')
  await book('Harbor Signal', 'audiobook')
  await book('Grown-up Matters', 'ebook')
  await book('Ink Panels', 'comic')
  await Work.update({ ageRating: 18 }, { where: { id: ids['Grown-up Matters'] } })
  await Work.update({ ageRating: 6 }, { where: { id: [ids['Orbit Notes'], ids['Harbor Signal'], ids['Ink Panels']] } })
  admin = await userWithToken('admin', 'admin')
  ada = await userWithToken('ada', 'user')
  ben = await userWithToken('ben', 'user')
  kid = await userWithToken('kid', 'user')
  await kid.user.update({ maxAgeRating: 12, includeUnrated: false })
})
afterAll(() => sequelize.close())

describe('sharing and the feed', () => {
  it('is off for each person until they turn it on', async () => {
    expect((await api(ada).get('/social').expect(200)).body).toEqual({ enabled: true, share: false, shareHighlights: false })
    await recordProgress({ userId: ada.id, holdingId: await holdingOf('Orbit Notes'), fraction: 0.1, at: at('2026-06-01T10:00:00Z') })
    expect(await feedOf(ben)).toEqual([])
    expect((await api(ada).patch('/social', { share: true }).expect(200)).body.share).toBe(true)
    expect(await feedOf(ben)).toEqual([expect.objectContaining({ kind: 'started', username: 'ada', work: expect.objectContaining({ title: 'Orbit Notes' }) })])
  })

  it('shows finishes, ratings and reviews, newest first', async () => {
    await recordProgress({ userId: ada.id, holdingId: await holdingOf('Orbit Notes'), fraction: 1, finished: true, at: at('2026-06-03T10:00:00Z') })
    await api(ada).patch(`/journal/works/${ids['Orbit Notes']}`, { rating: 4.5, review: 'Lovely.' }).expect(200)
    const items = await feedOf(ben)
    expect(items.map((i) => i.kind)).toEqual(['reviewed', 'finished', 'started'])
    expect(items[0].review).toBe('Lovely.')
  })

  it('leaves out a book its reader keeps private', async () => {
    await recordProgress({ userId: ada.id, holdingId: await holdingOf('Harbor Signal'), fraction: 0.2, at: at('2026-06-04T10:00:00Z') })
    expect((await feedOf(ben)).some((i) => i.work?.title === 'Harbor Signal')).toBe(true)
    await api(ada).patch(`/journal/works/${ids['Harbor Signal']}`, { private: true }).expect(200)
    expect((await feedOf(ben)).some((i) => i.work?.title === 'Harbor Signal')).toBe(false)
    await api(ada).patch(`/journal/works/${ids['Harbor Signal']}`, { private: false }).expect(200)
  })

  it('leaves out books the person looking may not see', async () => {
    await recordProgress({ userId: ada.id, holdingId: await holdingOf('Grown-up Matters'), fraction: 0.3, at: at('2026-06-05T10:00:00Z') })
    await api(ada).patch(`/journal/works/${ids['Grown-up Matters']}`, { review: 'Not for children.' }).expect(200)
    expect((await feedOf(ben)).some((i) => i.work?.title === 'Grown-up Matters')).toBe(true)
    const seen = await feedOf(kid)
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.some((i) => i.work?.title === 'Grown-up Matters')).toBe(false)
    expect(JSON.stringify(seen)).not.toContain('Not for children')
  })

  it('pages back through older lines', async () => {
    const first = (await api(ben).get('/social/feed?limit=2').expect(200)).body
    expect(first.items.length).toBeLessThanOrEqual(2)
    expect(first.next).toBeTruthy()
    const second = (await api(ben).get(`/social/feed?limit=2&before=${encodeURIComponent(first.next)}`).expect(200)).body
    const all = await feedOf(ben)
    expect([...first.items, ...second.items].map((i: { kind: string }) => i.kind)).toEqual(all.slice(0, first.items.length + second.items.length).map((i) => i.kind))
  })

  it('stops sharing at once when turned off, and is shut in kids mode', async () => {
    await api(ada).patch('/social', { share: false }).expect(200)
    expect(await feedOf(ben)).toEqual([])
    await api(ada).patch('/social', { share: true }).expect(200)
    await ben.user.update({ kidsMode: true })
    await api(ben).get('/social/feed').expect(403)
    await api(ben).patch('/social', { share: true }).expect(403)
    await api(ben).get('/social/together').expect(403)
    await ben.user.update({ kidsMode: false })
  })
})

describe('recommendations', () => {
  it('reaches the person, with a notification, and can be put away or taken back', async () => {
    await api(ada).post('/social/recommendations', { workId: ids['Orbit Notes'], toUserIds: [ben.id], note: 'You will like this.' }).expect(201)
    const got = (await api(ben).get('/social/recommendations').expect(200)).body
    expect(got.received).toEqual([expect.objectContaining({ username: 'ada', note: 'You will like this.', work: expect.objectContaining({ title: 'Orbit Notes' }) })])
    expect(await Notification.count({ where: { userId: ben.id, event: 'social.recommendation' } })).toBe(1)
    // Again: the note changes, nobody is told twice.
    await api(ada).post('/social/recommendations', { workId: ids['Orbit Notes'], toUserIds: [ben.id], note: 'Really.' }).expect(201)
    expect(await Notification.count({ where: { userId: ben.id, event: 'social.recommendation' } })).toBe(1)
    expect((await api(ada).get('/social/recommendations')).body.sent[0]).toMatchObject({ username: 'ben', note: 'Really.' })

    await api(ben).delete(`/social/recommendations/${got.received[0].id}`).expect(204)
    expect((await api(ben).get('/social/recommendations')).body.received).toEqual([])
    expect(await Recommendation.count()).toBe(1)
    await api(ada).delete(`/social/recommendations/${got.received[0].id}`).expect(204)
    expect(await Recommendation.count()).toBe(0)
    await api(kid).delete(`/social/recommendations/${got.received[0].id}`).expect(404)
  })

  it("never shows or announces a book outside the other person's limits, and doesn't say so", async () => {
    await api(ada).post('/social/recommendations', { workId: ids['Grown-up Matters'], toUserIds: [kid.id] }).expect(201)
    expect((await api(kid).get('/social/recommendations')).body.received).toEqual([])
    expect(await Notification.count({ where: { userId: kid.id } })).toBe(0)
    await api(ada).post('/social/recommendations', { workId: ids['Ink Panels'], toUserIds: [kid.id] }).expect(201)
    expect((await api(kid).get('/social/recommendations')).body.received).toHaveLength(1)
  })

  it('refuses a book the sender may not see, themselves, strangers and guests', async () => {
    await api(kid).post('/social/recommendations', { workId: ids['Grown-up Matters'], toUserIds: [ada.id] }).expect(404)
    await api(ada).post('/social/recommendations', { workId: ids['Orbit Notes'], toUserIds: [ada.id] }).expect(400)
    await api(ada).post('/social/recommendations', { workId: ids['Orbit Notes'], toUserIds: ['00000000-0000-4000-8000-000000000000'] }).expect(400)
    const guest = await userWithToken('guest', 'guest')
    await api(guest).post('/social/recommendations', { workId: ids['Orbit Notes'], toUserIds: [ada.id] }).expect(403)
    await api(guest).get('/social/people').expect(403)
    expect((await api(ada).get('/social/people').expect(200)).body.people.map((p: { username: string }) => p.username)).toEqual(['admin', 'ben', 'guest', 'kid'])
  })
})

describe('reading together', () => {
  let groupId = ''

  it("shows an invited person's place only after they join", async () => {
    await recordProgress({ userId: ben.id, holdingId: await holdingOf('Ink Panels'), fraction: 0.2, at: at('2026-06-06T10:00:00Z') })
    const made = (await api(ada).post('/social/together', { workId: ids['Ink Panels'], name: 'Summer comic', userIds: [ben.id, kid.id] }).expect(201)).body
    groupId = made.id
    expect(made.members).toEqual([
      expect.objectContaining({ username: 'ada', joined: true, fraction: 0 }),
      expect.objectContaining({ username: 'ben', joined: false, fraction: null }),
      expect.objectContaining({ username: 'kid', joined: false, fraction: null })
    ])
    expect(await Notification.count({ where: { userId: ben.id, event: 'social.together' } })).toBe(1)
    const invited = (await api(ben).get('/social/together').expect(200)).body.groups
    expect(invited).toEqual([expect.objectContaining({ id: groupId, joined: false, name: 'Summer comic' })])
    await api(ben).post(`/social/together/${groupId}/notes`, { text: 'Hello' }).expect(400)
    const joined = (await api(ben).post(`/social/together/${groupId}/join`).expect(200)).body
    expect(joined.members.find((m: { username: string }) => m.username === 'ben')).toMatchObject({ joined: true, fraction: 0.2 })
  })

  it("keeps a note shut until the reader gets to its place", async () => {
    await recordProgress({ userId: ada.id, holdingId: await holdingOf('Ink Panels'), fraction: 0.6, at: at('2026-06-07T10:00:00Z') })
    await api(ada).post(`/social/together/${groupId}/notes`, { text: 'The twist!' }).expect(201)
    await api(ada).post(`/social/together/${groupId}/notes`, { text: 'Nice opening.', fraction: 0.05 }).expect(201)
    let seen = (await api(ben).get(`/social/together/${groupId}`).expect(200)).body
    expect(seen.notes).toEqual([
      expect.objectContaining({ text: 'Nice opening.', locked: false, username: 'ada' }),
      expect.objectContaining({ text: null, locked: true, fraction: 0.6 })
    ])
    await recordProgress({ userId: ben.id, holdingId: await holdingOf('Ink Panels'), fraction: 0.6, at: at('2026-06-08T10:00:00Z') })
    seen = (await api(ben).get(`/social/together/${groupId}`).expect(200)).body
    expect(seen.notes[1]).toMatchObject({ text: 'The twist!', locked: false })
    await api(ben).delete(`/social/together/notes/${seen.notes[1].id}`).expect(404)
    await api(ada).delete(`/social/together/notes/${seen.notes[1].id}`).expect(204)
  })

  it("is hidden from people who aren't in it or may not see its book", async () => {
    await api(admin).get(`/social/together/${groupId}`).expect(404)
    const adult = (await api(ada).post('/social/together', { workId: ids['Grown-up Matters'], userIds: [kid.id] }).expect(201)).body
    const kidsGroups = (await api(kid).get('/social/together').expect(200)).body.groups
    expect(kidsGroups.map((g: { id: string }) => g.id)).toEqual([groupId])
    await api(kid).get(`/social/together/${adult.id}`).expect(404)
    await api(kid).post(`/social/together/${adult.id}/join`).expect(404)
    await api(ben).delete(`/social/together/${adult.id}`).expect(404)
    await api(ada).delete(`/social/together/${adult.id}`).expect(204)
  })

  it('goes away when the last member leaves, and tidies up after a deleted account', async () => {
    await api(kid).post(`/social/together/${groupId}/leave`).expect(204)
    await api(ada).post(`/social/together/${groupId}/leave`).expect(204)
    expect(await ReadingGroup.count()).toBe(1)
    const temp = await userWithToken('temp', 'user')
    const solo = (await api(temp).post('/social/together', { workId: ids['Orbit Notes'], userIds: [ada.id] }).expect(201)).body
    await api(ada).post('/social/recommendations', { workId: ids['Orbit Notes'], toUserIds: [temp.id] }).expect(201)
    await api(admin).delete(`/admin/users/${temp.id}`).expect(204)
    expect(await ReadingGroup.findByPk(solo.id)).toBeNull()
    expect(await Recommendation.count({ where: { toUserId: temp.id } })).toBe(0)
    await api(ben).post(`/social/together/${groupId}/leave`).expect(204)
    expect(await ReadingGroup.count()).toBe(0)
  })
})

describe('achievements', () => {
  it('are earned from the journal and kept', async () => {
    const res = (await api(ada).get('/achievements?tz=Europe/Madrid').expect(200)).body
    const earned = res.achievements.filter((a: { earnedAt: string | null }) => a.earnedAt).map((a: { key: string }) => a.key)
    expect(earned).toEqual(expect.arrayContaining(['books-1', 'reviews-1', 'recommender']))
    expect(earned).not.toContain('books-5')
    expect(res.achievements.find((a: { key: string }) => a.key === 'books-5')).toMatchObject({ target: 5, progress: 1 })
    expect(res.fresh).toEqual(earned)
    // A second look earns nothing new.
    expect((await api(ada).get('/achievements').expect(200)).body.fresh).toEqual([])
    const line = (await feedOf(ben)).find((i) => i.kind === 'achievements')
    expect(line).toMatchObject({ username: 'ada' })
    expect(line!.achievements).toEqual(expect.arrayContaining(earned))
  })

  it('counts hours, streaks, formats and late sittings', async () => {
    const h = await holdingOf('Harbor Signal')
    // Three days running, each a sitting of 40 minutes starting at 01:00 in Madrid.
    for (const day of ['10', '11', '12']) {
      await recordProgress({ userId: ben.id, holdingId: h, fraction: 0.1, at: at(`2026-03-${day}T00:00:00Z`) })
      for (let m = 8; m <= 40; m += 8) await recordProgress({ userId: ben.id, holdingId: h, fraction: 0.1 + m / 1000, at: at(`2026-03-${day}T00:${String(m).padStart(2, '0')}:00Z`) })
    }
    await recordProgress({ userId: ben.id, holdingId: h, fraction: 1, finished: true, at: at('2026-03-12T00:45:00Z') })
    const t = await tally(ben.id, 'Europe/Madrid', at('2026-03-20T12:00:00Z'))
    expect(t).toMatchObject({ books: 1, audiobooks: 1, hours: 2, streak: 3, night: 3, early: 0, formats: 1 })
    const res = await evaluate(ben.id, 'Europe/Madrid', at('2026-03-20T12:00:00Z'))
    expect(res.fresh).toEqual(expect.arrayContaining(['books-1', 'hours-1', 'streak-3', 'listener', 'night-owl']))
    expect(res.fresh).not.toContain('marathon')
  })

  it('counts a book kept in two formats as the one it was finished in', async () => {
    const libraryId = (await Library.findOne())!.get('id') as string
    const both = await addWork(sequelize, {
      title: 'Two Ways Home',
      contributors: [{ name: 'Ada Example', role: 'author' }],
      editions: (['ebook', 'audiobook'] as const).map((format) => ({ format, holdings: [{ kind: 'local' as const, libraryId, files: [{ path: `/books/two-ways.${format}` }] }] }))
    })
    const cal = await userWithToken('cal', 'user')
    const ebook = await Holding.findOne({ include: [{ model: Edition, as: 'edition', where: { workId: both.get('id') as string, format: 'ebook' } }] })
    await recordProgress({ userId: cal.id, holdingId: ebook!.get('id') as string, fraction: 1, finished: true, at: at('2026-03-12T12:00:00Z') })
    expect(await tally(cal.id, 'UTC', at('2026-03-20T12:00:00Z'))).toMatchObject({ books: 1, audiobooks: 0, formats: 1 })
  })

  it('work in kids mode, and the daily check reaches recent readers', async () => {
    await kid.user.update({ kidsMode: true })
    await api(kid).get('/achievements').expect(200)
    await kid.user.update({ kidsMode: false })
    await Achievement.destroy({ where: { userId: ben.id } })
    await recordProgress({ userId: ben.id, holdingId: await holdingOf('Orbit Notes'), fraction: 0.5, at: new Date() })
    expect(await evaluateRecentReaders()).toBeGreaterThan(0)
    expect(await Achievement.count({ where: { userId: ben.id } })).toBeGreaterThan(0)
  })
})

describe('the server-wide switch', () => {
  it('lets only an admin turn sharing off, which shuts everything but achievements', async () => {
    await api(ada).put('/admin/social', { enabled: false }).expect(403)
    await api(admin).put('/admin/social', { enabled: false }).expect(200)
    expect((await api(ada).get('/social').expect(200)).body.enabled).toBe(false)
    await api(ada).get('/social/feed').expect(403)
    await api(ada).post('/social/recommendations', { workId: ids['Orbit Notes'], toUserIds: [ben.id] }).expect(403)
    await api(ada).get('/achievements').expect(200)
    await api(admin).put('/admin/social', { enabled: true }).expect(200)
    await api(ada).get('/social/feed').expect(200)
    expect(await User.count()).toBeGreaterThan(3)
  })
})
