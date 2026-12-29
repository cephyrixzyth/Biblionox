import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Sequelize } from 'sequelize'
import request from 'supertest'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { JobQueue } from '../src/jobs/queue.js'
import { Library, Podcast, PodcastEpisode, PodcastProgress } from '../src/model/index.js'
import { downloadEpisode } from '../src/podcasts/download.js'
import { matchesRules } from '../src/podcasts/rules.js'
import { definePodcastJobs } from '../src/podcasts/jobs.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

const AUDIO = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(5000, 7)])
const LOGIN = `Basic ${Buffer.from('ana:s3a side').toString('base64')}`
let items: Record<string, { guid: string; title: string; day: number; season?: number; minutes?: number }[]> = {}
let seen: { path: string; host?: string; auth?: string }[] = []
let server: Server
let elsewhere: Server
let base = ''
let otherHost = ''
let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let ana: Record<string, string>
let bo: Record<string, string>
let anaId = ''

const rss = (show: string) => `<?xml version="1.0"?><rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>${show}</title>${(items[show] ?? [])
  .map(
    (e) => `<item><title>${e.title}</title><guid>${e.guid}</guid><pubDate>${new Date(Date.UTC(2026, 10, e.day)).toUTCString()}</pubDate>${e.season ? `<itunes:season>${e.season}</itunes:season>` : ''}${e.minutes ? `<itunes:duration>${e.minutes * 60}</itunes:duration>` : ''}<enclosure url="${show === 'secret' && e.guid === 's2' ? otherHost : base}/audio/${show}/${e.guid}.mp3" type="audio/mpeg" length="1"/></item>`
  )
  .join('')}</channel></rss>`

beforeAll(async () => {
  const listen = (s: Server) => new Promise<string>((done) => s.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)))
  server = createServer((req, res) => {
    const path = req.url ?? ''
    seen.push({ path, auth: req.headers.authorization })
    if (path.includes('secret') && req.headers.authorization !== LOGIN) return void (res.writeHead(401), res.end())
    if (path.startsWith('/audio/')) {
      const range = /^bytes=(\d+)-/.exec(req.headers.range ?? '')
      const body = range ? AUDIO.subarray(Number(range[1])) : AUDIO
      res.writeHead(range ? 206 : 200, { 'Content-Type': 'audio/mpeg', 'Content-Length': body.length, ...(range && { 'Content-Range': `bytes ${range[1]}-${AUDIO.length - 1}/${AUDIO.length}` }) })
      return void res.end(body)
    }
    res.writeHead(200, { 'Content-Type': 'application/rss+xml' })
    res.end(rss(path.slice(6)))
  })
  elsewhere = createServer((req, res) => {
    seen.push({ path: req.url ?? '', host: 'elsewhere', auth: req.headers.authorization })
    res.writeHead(200, { 'Content-Type': 'audio/mpeg' })
    res.end(AUDIO)
  })
  base = await listen(server)
  otherHost = await listen(elsewhere)
  items = {
    tide: [
      { guid: 't1', title: 'One', day: 1, season: 1, minutes: 30 },
      { guid: 't2', title: 'Two', day: 2, season: 1, minutes: 30 },
      { guid: 't3', title: 'Three', day: 3, season: 2, minutes: 30 }
    ],
    moor: [{ guid: 'm1', title: 'Heath', day: 9, minutes: 5 }],
    secret: [
      { guid: 's1', title: 'Members', day: 4 },
      { guid: 's2', title: 'Hosted elsewhere', day: 5 }
    ]
  }
  sequelize = await freshDatabase()
  const queue = new JobQueue()
  definePodcastJobs(queue, sequelize, undefined, { reschedule: false })
  app = createApp(sequelize, { queue })
  const a = await userWithToken('ana', 'user')
  ana = a.auth
  anaId = a.id
  bo = (await userWithToken('bo', 'user')).auth
  await Library.create({ name: 'Podcasts', type: 'podcasts', folders: [tempDir('podcast-shows')] })
})
afterAll(async () => {
  await Promise.all([server, elsewhere].map((s) => new Promise((r) => s.close(r))))
  await sequelize.close()
})

const api = (method: 'get' | 'post' | 'put' | 'patch', path: string, as = ana, body?: object) => {
  const r = request(app)[method](`/api/v2/podcasts${path}`).set(as)
  return body ? r.send(body) : r
}
const add = async (show: string, extra: object = {}) => (await api('post', '', ana, { feedUrl: `${base}/feed/${show}`, ...extra })).body.id as string
const titles = (r: { body: { episodes: { title: string }[] } }) => r.body.episodes.map((e) => e.title)

let tide = ''
let moor = ''

it('keeps a folder, priority and order for each person', async () => {
  tide = await add('tide')
  moor = await add('moor')
  await api('put', `/${tide}/subscription`, bo)
  const saved = await api('put', `/${tide}/mine`, ana, { folder: ' Sea ', priority: true, oldestFirst: true })
  expect(saved.body).toEqual({ folder: 'Sea', priority: true, oldestFirst: true })
  const list = (await api('get', '')).body.podcasts
  expect(list.find((s: { id: string }) => s.id === tide).mine).toEqual({ folder: 'Sea', priority: true, oldestFirst: true })
  expect((await api('get', '', bo)).body.podcasts[0].mine).toEqual({ folder: null, priority: false, oldestFirst: false })
  expect((await api('put', `/${tide}/mine`, ana, { folder: 'x'.repeat(81) })).status).toBe(400)
  expect((await api('put', `/${moor}/mine`, bo, { priority: true })).status).toBe(400)
})

it('lists episodes in the order chosen, by season, and only unplayed ones', async () => {
  expect(titles(await api('get', `/${tide}`))).toEqual(['One', 'Two', 'Three'])
  expect(titles(await api('get', `/${tide}`, bo))).toEqual(['Three', 'Two', 'One'])
  const season = await api('get', `/${tide}?season=1`)
  expect(titles(season)).toEqual(['One', 'Two'])
  expect(season.body.seasons).toEqual([1, 2])
  const one = await PodcastEpisode.findOne({ where: { title: 'One' } })
  await PodcastProgress.create({ userId: anaId, episodeId: one!.get('id'), positionSec: 0, finished: true })
  const left = await api('get', `/${tide}?filter=unplayed`)
  expect(titles(left)).toEqual(['Two', 'Three'])
  expect(left.body.total).toBe(2)
})

it('puts new episodes of priority shows first', async () => {
  expect(titles(await api('get', '/episodes/recent'))).toEqual(['Three', 'Two', 'Heath'])
  expect(titles(await api('get', '/episodes/recent', bo))).toEqual(['Three', 'Two', 'One'])
})

it('marks an episode and everything older as played, for that person only', async () => {
  const two = (await PodcastEpisode.findOne({ where: { title: 'Two' } }))!.get('id')
  expect((await api('post', `/${tide}/played`, bo, { through: two })).body).toEqual({ marked: 2 })
  expect(titles(await api('get', `/${tide}?filter=unplayed`, bo))).toEqual(['Three'])
  expect((await api('post', `/${tide}/played`, bo, {})).body).toEqual({ marked: 1 })
  expect(titles(await api('get', `/${tide}?filter=unplayed`))).toEqual(['Two', 'Three'])
  expect((await api('post', `/${moor}/played`, bo, { through: two })).status).toBe(400)
})

it('matches words whole or in part, and lengths', () => {
  const e = { title: 'Bonus: The Long Tide', durationSec: 600 }
  expect(matchesRules(e, {})).toBe(true)
  expect(matchesRules(e, { include: ['tide', 'moor'] })).toBe(true)
  expect(matchesRules(e, { include: ['moor'] })).toBe(false)
  expect(matchesRules(e, { exclude: ['BONUS'] })).toBe(false)
  expect(matchesRules(e, { minMinutes: 11 })).toBe(false)
  expect(matchesRules(e, { maxMinutes: 10 })).toBe(true)
  // A feed that gives no length can't fail a rule about it.
  expect(matchesRules({ title: 'x' }, { minMinutes: 11 })).toBe(true)
})

it('leaves out new episodes the rules of a show turn away', async () => {
  const rules = { include: [], exclude: ['trailer'], minMinutes: 10, maxMinutes: 0 }
  expect((await api('patch', `/${moor}`, ana, { rules })).body.rules).toEqual({ exclude: ['trailer'], minMinutes: 10 })
  items.moor.push({ guid: 'm2', title: 'Season trailer', day: 10, minutes: 20 }, { guid: 'm3', title: 'Short', day: 11, minutes: 2 }, { guid: 'm4', title: 'Bog', day: 12, minutes: 40 })
  await api('post', `/${moor}/refresh`)
  const status = Object.fromEntries((await PodcastEpisode.findAll({ where: { podcastId: moor } })).map((e) => [e.get('title'), e.get('status')]))
  expect(status).toEqual({ Heath: 'new', 'Season trailer': 'ignored', Short: 'ignored', Bog: 'new' })
  expect((await api('patch', `/${moor}`, ana, { rules: { exclude: 'trailer' } })).status).toBe(400)
})

it('reads a feed that asks for a sign-in, and shows it only to the person who added it', async () => {
  expect((await api('post', '', ana, { feedUrl: `${base}/feed/secret` })).status).toBe(400)
  const id = await add('secret', { login: { username: 'ana', password: 's3a side' } })
  const show = await api('get', `/${id}`)
  expect(show.body).toMatchObject({ private: true, episodes: [{ title: 'Hosted elsewhere' }, { title: 'Members' }] })
  expect(JSON.stringify(show.body)).not.toContain('s3a')
  expect((await Podcast.findByPk(id))!.get('login')).not.toContain('s3a')

  expect((await api('get', '?all=1', bo)).body.podcasts.map((s: { id: string }) => s.id)).not.toContain(id)
  expect((await api('get', `/${id}`, bo)).status).toBe(404)
  expect((await api('put', `/${id}/subscription`, bo)).status).toBe(404)
  expect((await api('post', '', bo, { feedUrl: `${base}/feed/secret` })).status).toBe(400)
  const members = (await PodcastEpisode.findOne({ where: { title: 'Members' } }))!.get('id') as string
  expect((await api('get', `/episodes/${members}`, bo)).status).toBe(404)
  expect((await api('get', `/episodes/${members}/audio`, bo)).status).toBe(404)

  // The address can carry the sign-in too, and whoever added the show may remove it.
  const again = await api('post', '', bo, { feedUrl: `${base.replace('//', '//ana:s3a%20side@')}/feed/secret` })
  expect(again.status).toBe(201)
  expect(again.body.feedUrl).toBe(`${base}/feed/secret`)
  expect(again.body.id).not.toBe(id)
  const remove = (as: Record<string, string>) => request(app).delete(`/api/v2/podcasts/${again.body.id}`).set(as)
  expect((await remove(ana)).status).toBe(404)
  expect((await remove(bo)).status).toBe(204)
})

it('plays and downloads private episodes with the sign-in, which never goes to another site', async () => {
  const id = async (title: string) => (await PodcastEpisode.findOne({ where: { title } }))!.get('id') as string
  const part = await api('get', `/episodes/${await id('Members')}/audio`).set('Range', 'bytes=5000-')
  expect(part.status).toBe(206)
  expect(part.headers['content-range']).toBe('bytes 5000-5002/5003')
  await downloadEpisode(await id('Members'))
  seen = []
  await downloadEpisode(await id('Hosted elsewhere'))
  expect(seen).toEqual([{ path: '/audio/secret/s2.mp3', host: 'elsewhere', auth: undefined }])
})
