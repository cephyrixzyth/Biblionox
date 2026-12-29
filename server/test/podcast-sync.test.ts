import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Sequelize } from 'sequelize'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { hashPassword } from '../src/auth/index.js'
import { resetRateLimits } from '../src/auth/rate-limit.js'
import { JobQueue } from '../src/jobs/queue.js'
import { Podcast, PodcastEpisode, PodcastProgress, PodcastSubscription, PodcastSyncAccount, PodcastWaitingPlace, User } from '../src/model/index.js'
import { resetOutsideSettingsCache } from '../src/outside/settings.js'
import { actionTime } from '../src/podcasts/exchange.js'
import { definePodcastJobs } from '../src/podcasts/jobs.js'
import { refreshPodcast } from '../src/podcasts/shows.js'
import { freshDatabase, userWithToken } from './helpers.js'

let feeds: Server
let origin: Server
let base = ''
let home = ''
let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let ana: Awaited<ReturnType<typeof userWithToken>>
let bo: Awaited<ReturnType<typeof userWithToken>>
let guest: Awaited<ReturnType<typeof userWithToken>>

const rss = (show: string) => `<?xml version="1.0"?><rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>Show ${show}</title>${[1, 2, 3]
  .map((n) => `<item><title>${show} ${n}</title><guid>${show}-${n}</guid><itunes:duration>1000</itunes:duration><enclosure url="${base}/audio/${show}${n}.mp3" type="audio/mpeg" length="1"/></item>`)
  .join('')}</channel></rss>`
const feed = (show: string) => `${base}/feed/${show}`
const file = (show: string, n: number) => `${base}/audio/${show}${n}.mp3`

const listen = (s: Server) => new Promise<string>((done) => s.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)))
const follow = (who: typeof ana, show: string) => request(app).post('/api/v2/podcasts').set(who.auth).send({ feedUrl: feed(show) })
const podcastOf = (show: string) => Podcast.findOne({ where: { title: `Show ${show}` } })
const placeOf = async (who: typeof ana, guid: string) => {
  const e = await PodcastEpisode.findOne({ where: { guid } })
  return e && PodcastProgress.findOne({ where: { userId: who.id, episodeId: e.get('id') } })
}
const listen2 = async (who: typeof ana, guid: string, body: object) => {
  const e = await PodcastEpisode.findOne({ where: { guid } })
  return request(app).post(`/api/v2/podcasts/episodes/${e!.get('id')}/progress`).set(who.auth).send(body)
}
const follows = async (who: typeof ana) => {
  const subs = await PodcastSubscription.findAll({ where: { userId: who.id } })
  const shows = await Podcast.findAll({ where: { id: subs.map((s) => s.get('podcastId') as string) } })
  return shows.map((s) => (s.get('feedUrl') as string).split('/').pop()).sort()
}

beforeAll(async () => {
  feeds = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/rss+xml' })
    res.end(rss((req.url ?? '').slice(6)))
  })
  base = await listen(feeds)
  sequelize = await freshDatabase()
  resetOutsideSettingsCache()
  const queue = new JobQueue()
  definePodcastJobs(queue, sequelize, undefined, { reschedule: false })
  app = createApp(sequelize, { queue })
  origin = createServer(app)
  home = await listen(origin)
  ana = await userWithToken('ana', 'admin')
  bo = await userWithToken('bo.b', 'user')
  guest = await userWithToken('guest', 'guest')
  for (const u of [bo, guest]) await User.update({ passwordHash: await hashPassword('s3a side') }, { where: { id: u.id } })
  await follow(bo, 'tide').expect(201)
})
beforeEach(() => resetRateLimits())
afterAll(async () => {
  await Promise.all([feeds, origin].map((s) => new Promise((r) => s.close(r))))
  await sequelize.close()
})

it('reads the times apps send', () => {
  expect(actionTime('2020-01-02T03:04:05')!.toISOString()).toBe('2020-01-02T03:04:05.000Z')
  expect(actionTime('2020-01-02T03:04:05+01:00')!.toISOString()).toBe('2020-01-02T02:04:05.000Z')
  expect(actionTime(1577934245)!.toISOString()).toBe('2020-01-02T03:04:05.000Z')
  expect(actionTime('2999-01-01T00:00:00')!.getTime()).toBeLessThanOrEqual(Date.now())
  expect(actionTime('soon')).toBeNull()
})

describe('an app with devices and a session cookie', () => {
  const call = (method: 'get' | 'post' | 'put', path: string) => request(app)[method](path).auth('bo.b', 's3a side')

  it('signs in and gets a cookie that works for that person only', async () => {
    expect((await request(app).post('/api/2/auth/bo.b/login.json')).status).toBe(401)
    expect((await request(app).post('/api/2/auth/bo.b/login.json').auth('bo.b', 'no')).status).toBe(401)
    expect((await call('post', '/api/2/auth/ana/login.json')).status).toBe(401)
    const res = await call('post', '/api/2/auth/bo.b/login.json')
    expect(res.status).toBe(200)
    const cookie = res.headers['set-cookie'][0]
    expect(cookie).toMatch(/^sessionid=.*HttpOnly.*SameSite=Strict/)
    const jar = cookie.split(';')[0]
    expect((await request(app).get('/api/2/devices/bo.b.json').set('Cookie', jar)).body).toEqual([])
    expect((await request(app).get('/api/2/devices/ana.json').set('Cookie', jar)).status).toBe(401)
    // It is no sign-in anywhere else.
    expect((await request(app).get('/api/v2/me').set('Cookie', jar)).status).toBe(401)
    expect((await request(app).get('/api/v2/me').set('Authorization', `Bearer ${jar.slice(10)}`)).status).toBe(401)
    await User.update({ disabled: true }, { where: { id: bo.id } })
    expect((await request(app).get('/api/2/devices/bo.b.json').set('Cookie', jar)).status).toBe(401)
    await User.update({ disabled: false }, { where: { id: bo.id } })
  })

  it('names its device and gets the shows, in each form', async () => {
    await call('post', '/api/2/devices/bo.b/my-phone.json').send({ caption: 'Phone', type: 'mobile' }).expect(200)
    expect((await call('get', '/api/2/devices/bo.b.json')).body).toEqual([{ id: 'my-phone', caption: 'Phone', type: 'mobile', subscriptions: 1 }])
    expect((await call('get', '/subscriptions/bo.b/my-phone.json')).body).toEqual([feed('tide')])
    expect((await call('get', '/subscriptions/bo.b.txt')).text).toBe(feed('tide'))
    expect((await call('get', '/subscriptions/bo.b.opml')).text).toContain(`xmlUrl="${feed('tide')}"`)
    expect((await call('get', '/clientconfig.json')).body.mygpo.baseurl).toMatch(/^http:\/\/127/)
  })

  it('follows new feeds, keeps places in them until they are read, and tells what changed', async () => {
    const first = await call('get', '/api/2/subscriptions/bo.b/my-phone.json?since=0')
    expect(first.body).toMatchObject({ add: [feed('tide')], remove: [] })
    const up = await call('post', '/api/2/subscriptions/bo.b/my-phone.json').send({ add: [feed('moor'), 'not a feed'], remove: [] })
    expect(up.body).toMatchObject({ timestamp: expect.any(Number), update_urls: [] })
    const sent = await call('post', '/api/2/episodes/bo.b.json').send([
      { podcast: feed('moor'), episode: file('moor', 1), device: 'my-phone', action: 'play', timestamp: '2024-05-01T10:00:00', started: 0, position: 400, total: 1000 },
      { podcast: feed('moor'), episode: file('moor', 2), action: 'PLAY', timestamp: '2024-05-01T11:00:00', started: 0, position: 995, total: 1000 },
      { podcast: feed('moor'), episode: file('moor', 3), action: 'download', timestamp: '2024-05-01T11:00:00' },
      { podcast: feed('tide'), episode: 'https://moved.example/1.mp3', guid: 'tide-1', action: 'play', timestamp: '2024-05-01T12:00:00', position: 30, total: 1000 },
      { podcast: feed('unknown'), episode: file('unknown', 1), action: 'play', timestamp: '2024-05-01T12:00:00', position: 30, total: 1000 },
      'rubbish'
    ])
    expect(sent.status).toBe(200)
    // Known by the id its feed gives it, although the file has moved.
    expect((await placeOf(bo, 'tide-1'))!.get()).toMatchObject({ positionSec: 30, finished: false })
    const waiting = await PodcastWaitingPlace.findAll()
    expect(waiting).toHaveLength(2)
    await refreshPodcast(sequelize, waiting[0].get('podcastId') as string)
    expect((await placeOf(bo, 'moor-1'))!.get()).toMatchObject({ positionSec: 400, finished: false })
    expect((await placeOf(bo, 'moor-2'))!.get()).toMatchObject({ finished: true })
    expect(await PodcastWaitingPlace.count()).toBe(0)

    const all = await call('get', '/api/2/episodes/bo.b.json')
    expect(all.body.actions).toContainEqual({ podcast: feed('moor'), episode: file('moor', 1), guid: 'moor-1', action: 'play', timestamp: '2024-05-01T10:00:00', started: 0, position: 400, total: 1000 })
    expect(all.body.actions.find((a: { guid: string }) => a.guid === 'moor-2')).toMatchObject({ position: 1000, total: 1000 })
    // Reached in May, but only heard of now: an app that last asked a minute ago must hear of it.
    expect((await call('get', `/api/2/episodes/bo.b.json?since=${Math.floor(Date.now() / 1000) - 60}`)).body.actions).toHaveLength(3)
    expect((await call('get', `/api/2/episodes/bo.b.json?since=${Math.floor(Date.now() / 1000) + 60}`)).body.actions).toHaveLength(0)
  })

  it('keeps the newest place, whoever sends it', async () => {
    await listen2(bo, 'moor-1', { positionSec: 700, durationSec: 1000 })
    const old = { podcast: feed('moor'), episode: file('moor', 1), action: 'play', timestamp: '2024-06-01T00:00:00', position: 100, total: 1000 }
    await call('post', '/api/2/episodes/bo.b.json').send([old])
    expect((await placeOf(bo, 'moor-1'))!.get('positionSec')).toBe(700)
    // Started over in an app.
    await call('post', '/api/2/episodes/bo.b.json').send([{ podcast: feed('moor'), episode: file('moor', 2), action: 'new', timestamp: new Date().toISOString() }])
    expect(await placeOf(bo, 'moor-2')).toBeNull()
  })

  it('tells apps what was unfollowed here, until it is followed again', async () => {
    const since = Math.floor(Date.now() / 1000) - 1
    const moor = (await podcastOf('moor'))!.get('id')
    await request(app).delete(`/api/v2/podcasts/${moor}/subscription`).set(bo.auth).expect(204)
    expect((await call('get', `/api/2/subscriptions/bo.b/x.json?since=${since}`)).body).toMatchObject({ remove: [feed('moor')] })
    await follow(bo, 'moor')
    expect((await call('get', `/api/2/subscriptions/bo.b/x.json?since=${since}`)).body).toMatchObject({ remove: [], add: expect.arrayContaining([feed('moor')]) })
    // An app that starts out empty and sends its whole list takes nothing away.
    await call('put', '/subscriptions/bo.b/new.txt').set('Content-Type', 'text/plain').send('').expect(200)
    expect(await follows(bo)).toEqual(['moor', 'tide'])
    await call('post', '/api/2/subscriptions/bo.b/x.json').send({ remove: [feed('moor')] })
    expect(await follows(bo)).toEqual(['tide'])
  })

  it('lets guests follow only what is here, and an admin turn it all off', async () => {
    const asGuest = () => request(app).post('/api/2/subscriptions/guest/x.json').auth('guest', 's3a side')
    await asGuest().send({ add: [feed('tide'), feed('brand-new')] }).expect(200)
    expect(await follows(guest)).toEqual(['tide'])
    await request(app).put('/api/v2/admin/outside').set(ana.auth).send({ podcasts: false }).expect(200)
    expect((await call('get', '/api/2/devices/bo.b.json')).status).toBe(404)
    await request(app).put('/api/v2/admin/outside').set(ana.auth).send({ podcasts: true }).expect(200)
  })
})

// Ana's own podcasts here, kept in step with Bo's account, reached over the network like any other server.
describe.each(['gpodder', 'nextcloud'] as const)('an account elsewhere (%s)', (kind) => {
  const post = (path = '', body: object = {}) => request(app).post(`/api/v2/podcasts/sync/accounts${path}`).set(ana.auth).send(body)
  let id = ''
  const sync = async () => {
    const res = await post(`/${id}/sync`)
    expect(res.body.error).toBeUndefined()
    return res.body.report as { followed: number; unfollowed: number; placesIn: number; placesOut: number }
  }

  beforeAll(async () => {
    await PodcastSyncAccount.destroy({ where: {} })
    for (const u of [ana, bo]) {
      await PodcastProgress.destroy({ where: { userId: u.id } })
      await PodcastSubscription.destroy({ where: { userId: u.id } })
    }
    await sequelize.getQueryInterface().bulkDelete('podcast_unfollows', {})
    await follow(bo, 'tide')
    await follow(ana, 'cliff')
    await listen2(bo, 'tide-1', { positionSec: 50, durationSec: 1000 })
    await listen2(ana, 'cliff-1', { finished: true, durationSec: 1000 })
  })

  it('checks the password and the address before keeping them', async () => {
    expect((await post('', { kind, server: home, username: 'bo.b', password: 'wrong' })).body.error).toMatch(/refused the name or password/)
    expect((await post('', { kind, server: base, username: 'bo.b', password: 's3a side' })).body.error).toMatch(/no podcast sync server/i)
    expect((await post('', { kind, server: '', username: '', password: '' })).status).toBe(400)
    expect((await request(app).post('/api/v2/podcasts/sync/accounts').set(bo.auth).send({ kind, server: 'http://127.0.0.1:1', username: 'x', password: 'y' })).status).toBe(400)
    const res = await post('', { kind, server: `${home}/`, username: 'bo.b', password: 's3a side' })
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({ kind, server: home, username: 'bo.b', lastError: null, report: { followed: 1, placesOut: 1 } })
    expect(JSON.stringify(res.body)).not.toContain('s3a side')
    id = res.body.id
    expect((await PodcastSyncAccount.findByPk(id))!.get('password')).not.toContain('s3a side')
    expect((await request(app).get('/api/v2/podcasts/sync/accounts').set(bo.auth)).body.accounts).toEqual([])
  })

  it('leaves both sides with the same shows and places', async () => {
    expect(await follows(ana)).toEqual(['cliff', 'tide'])
    expect(await follows(bo)).toEqual(['cliff', 'tide'])
    expect((await placeOf(ana, 'tide-1'))!.get('positionSec')).toBe(50)
    expect((await placeOf(bo, 'cliff-1'))!.get('finished')).toBe(true)
    // Nothing new: nothing changes, however often it runs.
    for (let i = 0; i < 2; i++) expect(await sync()).toMatchObject({ followed: 0, unfollowed: 0, placesIn: 0 })
  })

  it('passes on what changes later, both ways', async () => {
    await listen2(bo, 'tide-1', { positionSec: 90, durationSec: 1000 })
    await listen2(ana, 'tide-2', { positionSec: 10, durationSec: 1000 })
    const cliff = (await podcastOf('cliff'))!.get('id')
    await request(app).delete(`/api/v2/podcasts/${cliff}/subscription`).set(bo.auth)
    await follow(bo, 'dune')
    expect(await sync()).toMatchObject({ followed: 1, unfollowed: 1, placesIn: 1 })
    expect(await follows(ana)).toEqual(['dune', 'tide'])
    expect((await placeOf(ana, 'tide-1'))!.get('positionSec')).toBe(90)
    expect((await placeOf(bo, 'tide-2'))!.get('positionSec')).toBe(10)

    // Dropped and followed again here: an echo of the dropping must not win.
    const tide = (await podcastOf('tide'))!.get('id')
    await request(app).delete(`/api/v2/podcasts/${tide}/subscription`).set(ana.auth)
    await sync()
    expect(await follows(bo)).toEqual(['dune'])
    await follow(ana, 'tide')
    await sync()
    expect(await follows(ana)).toEqual(['dune', 'tide'])
    expect(await follows(bo)).toEqual(['dune', 'tide'])
  })

  it('keeps private shows to itself, notes what goes wrong, and can be ended', async () => {
    await request(app).post('/api/v2/podcasts').set(ana.auth).send({ feedUrl: feed('hidden'), private: true }).expect(201)
    await sync()
    expect(await follows(bo)).toEqual(['dune', 'tide'])
    await User.update({ disabled: true }, { where: { id: bo.id } })
    expect((await post(`/${id}/sync`)).status).toBe(400)
    expect((await request(app).get('/api/v2/podcasts/sync/accounts').set(ana.auth)).body.accounts[0].lastError).toMatch(/refused/)
    await User.update({ disabled: false }, { where: { id: bo.id } })
    expect((await request(app).delete(`/api/v2/podcasts/sync/accounts/${id}`).set(bo.auth)).status).toBe(404)
    await request(app).delete(`/api/v2/podcasts/sync/accounts/${id}`).set(ana.auth).expect(204)
    await request(app).delete(`/api/v2/podcasts/${(await podcastOf('hidden'))!.get('id')}`).set(ana.auth).expect(204)
  })
})
