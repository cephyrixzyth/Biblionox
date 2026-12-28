import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import type { Sequelize } from 'sequelize'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { JobQueue } from '../src/jobs/queue.js'
import { scanLibrary } from '../src/library/scan.js'
import { Library, Podcast, PodcastEpisode, Work } from '../src/model/index.js'
import { episodeExtension, episodeFileName } from '../src/podcasts/download.js'
import { cleanFeedUrl, fetchFeed, parseDuration, parseFeed } from '../src/podcasts/feed.js'
import { definePodcastJobs, PODCAST_REFRESH_JOB } from '../src/podcasts/jobs.js'
import { buildOpml, parseOpml } from '../src/podcasts/opml.js'
import { setSearchEndpoints } from '../src/podcasts/search.js'
import { applyRetention } from '../src/podcasts/shows.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

// A stand-in podcast host: feeds whose episode lists the tests change, audio files, a moved feed
// and a stand-in directory for search.
const AUDIO = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(4096, 7)])
let episodesOf: Record<string, { guid: string; title: string; date: string; duration?: string }[]> = {}
let fetches: Record<string, number> = {}
let notModified = false

function rss(show: string, base: string) {
  const items = (episodesOf[show] ?? [])
    .map(
      (e) => `
    <item>
      <title><![CDATA[${e.title}]]></title>
      <guid isPermaLink="false">${e.guid}</guid>
      <pubDate>${e.date}</pubDate>
      <description><![CDATA[<p>Notes for ${e.title} &amp; more</p>]]></description>
      <enclosure url="${base}/audio/${show}/${e.guid}.mp3?ad=1" length="${AUDIO.length}" type="audio/mpeg"/>
      ${e.duration ? `<itunes:duration>${e.duration}</itunes:duration>` : ''}
      <itunes:episodeType>full</itunes:episodeType>
      <itunes:season>1</itunes:season>
      <podcast:chapters url="${base}/c/${e.guid}.json" type="application/json+chapters"/>
      <podcast:transcript url="${base}/t/${e.guid}.vtt" type="text/vtt"/>
    </item>`
    )
    .join('')
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:podcast="https://podcastindex.org/namespace/1.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>${show === 'harbor' ? 'Harbor Hours' : 'Orbit Talk'}</title>
    <link>https://example.org/${show}</link>
    <language>en</language>
    <itunes:author>Sam Host</itunes:author>
    <itunes:image href="${base}/img/${show}.jpg"/>
    <itunes:category text="Arts"><itunes:category text="Books"/></itunes:category>
    <itunes:explicit>false</itunes:explicit>
    <description>A show about ${show}.</description>${items}
  </channel>
</rss>`
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://x')
  const base = `http://${req.headers.host}`
  fetches[url.pathname] = (fetches[url.pathname] ?? 0) + 1
  if (url.pathname.startsWith('/feed/')) {
    if (notModified && req.headers['if-none-match'] === '"v1"') return void (res.writeHead(304), res.end())
    res.writeHead(200, { 'Content-Type': 'application/rss+xml', ETag: '"v1"' })
    return void res.end(rss(url.pathname.slice(6), base))
  }
  if (url.pathname === '/moved') return void (res.writeHead(301, { Location: '/feed/orbit' }), res.end())
  if (url.pathname === '/moved-then-elsewhere') return void (res.writeHead(301, { Location: '/new-home' }), res.end())
  if (url.pathname === '/new-home') return void (res.writeHead(302, { Location: '/feed/orbit' }), res.end())
  if (url.pathname === '/not-a-feed') return void (res.writeHead(200, { 'Content-Type': 'text/html' }), res.end('<html><body>hello</body></html>'))
  if (url.pathname.startsWith('/audio/')) {
    if (url.pathname.includes('broken')) return void (res.writeHead(404), res.end())
    res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': AUDIO.length })
    return void res.end(AUDIO)
  }
  if (url.pathname.startsWith('/c/')) return void res.end(JSON.stringify({ version: '1.2.0', chapters: [{ startTime: 0, title: 'Opening' }, { startTime: 30, title: 'The bell' }] }))
  if (url.pathname === '/t/h2.vtt') return void (res.writeHead(404), res.end())
  if (url.pathname.startsWith('/t/')) return void res.end('WEBVTT\n\n00:00.000 --> 00:02.000\n<v Sam>Good morning.\n')
  if (url.pathname === '/directory') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    return void res.end(
      JSON.stringify({
        resultCount: 2,
        results: [
          { collectionName: 'Harbor Hours', artistName: 'Sam Host', feedUrl: `${base}/feed/harbor`, artworkUrl600: `${base}/img/harbor.jpg`, genres: ['Books', 'Podcasts'], trackCount: 3 },
          { collectionName: 'No feed here', artistName: 'Nobody' }
        ]
      })
    )
  }
  res.writeHead(404)
  res.end()
}

let server: Server
let base = ''
let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let admin: Awaited<ReturnType<typeof userWithToken>>
let member: Awaited<ReturnType<typeof userWithToken>>
let guest: Awaited<ReturnType<typeof userWithToken>>
const queue = new JobQueue()
const podcastDir = tempDir('podcasts')
process.env.CACHE_DIR = tempDir('podcasts-cache')

const day = (n: number) => new Date(Date.UTC(2026, 11, n, 9)).toUTCString()

beforeAll(async () => {
  server = createServer((req, res) => void handle(req, res).catch((e) => (res.writeHead(500), res.end(String(e)))))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  setSearchEndpoints({ apple: `${base}/directory` })
  sequelize = await freshDatabase()
  definePodcastJobs(queue, sequelize, undefined, { reschedule: false })
  app = createApp(sequelize, { queue })
  admin = await userWithToken('pod-admin')
  member = await userWithToken('pod-member', 'user')
  guest = await userWithToken('pod-guest', 'guest')
  await Library.create({ name: 'Podcasts', type: 'podcasts', folders: [podcastDir] })
})

beforeEach(() => {
  episodesOf = {
    harbor: [
      { guid: 'h1', title: 'First light', date: day(1), duration: '12:30' },
      { guid: 'h2', title: 'Second tide', date: day(3), duration: '1:02:03' },
      { guid: 'h3', title: 'Third <b>bell</b>', date: day(5), duration: '600' }
    ],
    orbit: [{ guid: 'o1', title: 'Lift off', date: day(2) }]
  }
  fetches = {}
  notModified = false
})

afterAll(async () => {
  setSearchEndpoints(null)
  await new Promise((r) => server.close(r))
  await sequelize.close()
})

describe('feed reading', () => {
  it('reads shows, episodes, durations and namespaces', () => {
    const feed = parseFeed(rss('harbor', 'http://h'), 'http://h/feed/harbor')
    expect(feed.show).toMatchObject({ title: 'Harbor Hours', author: 'Sam Host', language: 'en', imageUrl: 'http://h/img/harbor.jpg', categories: ['Arts', 'Books'], explicit: false })
    expect(feed.episodes.map((e) => e.title)).toEqual(['Third bell', 'Second tide', 'First light'])
    expect(feed.episodes[1]).toMatchObject({ guid: 'h2', durationSec: 3723, season: 1, episodeType: 'full', enclosureType: 'audio/mpeg', transcriptUrl: 'http://h/t/h2.vtt' })
    expect(feed.episodes[0].description).toContain('Notes for Third <b>bell</b> &amp; more')
  })

  it('reads Atom feeds', () => {
    const atom = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Atom Show</title><logo>/logo.png</logo>
      <entry><id>tag:a,1</id><title>One</title><published>2026-01-02T00:00:00Z</published><link rel="enclosure" href="/one.ogg" type="audio/ogg" length="10"/></entry>
      <entry><id>tag:a,2</id><title>No audio</title></entry></feed>`
    const feed = parseFeed(atom, 'https://a.example/feed')
    expect(feed.show.title).toBe('Atom Show')
    expect(feed.episodes).toHaveLength(1)
    expect(feed.episodes[0]).toMatchObject({ guid: 'tag:a,1', enclosureUrl: 'https://a.example/one.ogg', enclosureType: 'audio/ogg' })
  })

  it('refuses pages that are not feeds', () => {
    expect(() => parseFeed('<html><body/></html>', 'http://x')).toThrow(/not a podcast feed/)
  })

  it('understands durations, app links and file names', () => {
    expect(parseDuration('45')).toBe(45)
    expect(parseDuration('01:00')).toBe(60)
    expect(parseDuration('soon')).toBeUndefined()
    expect(cleanFeedUrl('itpc://example.org/feed.xml')).toBe('https://example.org/feed.xml')
    expect(() => cleanFeedUrl('ftp://example.org')).toThrow()
    expect(episodeExtension('https://x/ep.m4a?x=1', 'audio/mpeg')).toBe('m4a')
    expect(episodeExtension('https://x/download', 'audio/ogg')).toBe('ogg')
    expect(episodeFileName({ title: 'What? Why: How', publishedAt: new Date('2026-12-01T00:00:00Z') }, 'mp3')).toBe('2026-12-01 - What Why How.mp3')
  })
})

describe('OPML', () => {
  it('reads nested lists and writes one back', () => {
    const feeds = parseOpml(`<?xml version="1.0"?><opml version="1.0"><body>
      <outline text="Folder"><outline text="A &amp; B" xmlUrl="https://a.example/rss"/><outline text="dup" xmlUrl="https://a.example/rss"/></outline>
      <outline title="C" xmlurl="https://c.example/rss"/><outline text="no feed"/></body></opml>`)
    expect(feeds).toEqual([
      { title: 'A & B', feedUrl: 'https://a.example/rss' },
      { title: 'C', feedUrl: 'https://c.example/rss' }
    ])
    const out = buildOpml([{ title: 'A & B', feedUrl: 'https://a.example/rss?x=1&y=2' }])
    expect(parseOpml(out)).toEqual([{ title: 'A & B', feedUrl: 'https://a.example/rss?x=1&y=2' }])
  })
})

describe('podcasts API', () => {
  let harborId = ''

  it('subscribes to a feed and lists its episodes', async () => {
    const res = await request(app).post('/api/v2/podcasts').set(member.auth).send({ feedUrl: `${base}/feed/harbor` })
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({ title: 'Harbor Hours', author: 'Sam Host', subscribed: true, episodes: 3, created: true })
    harborId = res.body.id
    const show = await request(app).get(`/api/v2/podcasts/${harborId}`).set(member.auth)
    expect(show.body.total).toBe(3)
    expect(show.body.episodes[0]).toMatchObject({ title: 'Third bell', status: 'new', durationSec: 600, progress: null })
    const list = await request(app).get('/api/v2/podcasts').set(member.auth)
    expect(list.body.podcasts).toHaveLength(1)
    expect(list.body.podcasts[0]).toMatchObject({ unplayed: 3, downloaded: 0 })
  })

  it('refuses pages that are not feeds, and new feeds from guests', async () => {
    const res = await request(app).post('/api/v2/podcasts').set(member.auth).send({ feedUrl: `${base}/not-a-feed` })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/not a podcast feed/)
    expect((await request(app).post('/api/v2/podcasts').set(guest.auth).send({ feedUrl: `${base}/feed/orbit` })).status).toBe(403)
    // A guest can follow a show already on the server.
    const again = await request(app).post('/api/v2/podcasts').set(guest.auth).send({ feedUrl: `${base}/feed/harbor` })
    expect(again.status).toBe(200)
    expect(again.body.id).toBe(harborId)
    expect((await request(app).get('/api/v2/podcasts').set(guest.auth)).body.podcasts).toHaveLength(1)
    expect((await request(app).delete(`/api/v2/podcasts/${harborId}/subscription`).set(guest.auth)).status).toBe(204)
    expect((await request(app).get('/api/v2/podcasts').set(guest.auth)).body.podcasts).toHaveLength(0)
    expect((await request(app).get('/api/v2/podcasts?all=1').set(guest.auth)).body.podcasts).toHaveLength(1)
  })

  it('keeps the new address of a feed, not where that sends people for now', async () => {
    const got = await fetchFeed(`${base}/moved-then-elsewhere`)
    expect(got).toMatchObject({ url: `${base}/new-home`, movedPermanently: true })
    expect(got.xml).toContain('Orbit Talk')
    expect(await fetchFeed(`${base}/new-home`)).toMatchObject({ url: `${base}/new-home`, movedPermanently: false })
  })

  it('follows a permanent redirect to the same show', async () => {
    const res = await request(app).post('/api/v2/podcasts').set(member.auth).send({ feedUrl: `${base}/moved` })
    expect(res.status).toBe(201)
    expect(res.body.feedUrl).toBe(`${base}/feed/orbit`)
    const twice = await request(app).post('/api/v2/podcasts').set(member.auth).send({ feedUrl: `${base}/feed/orbit` })
    expect(twice.status).toBe(200)
    expect(twice.body.id).toBe(res.body.id)
  })

  it('downloads an episode into the podcasts library and serves it', async () => {
    const ep = (await request(app).get(`/api/v2/podcasts/${harborId}`).set(member.auth)).body.episodes[1]
    expect((await request(app).post(`/api/v2/podcasts/episodes/${ep.id}/download`).set(guest.auth)).status).toBe(403)
    const res = await request(app).post(`/api/v2/podcasts/episodes/${ep.id}/download`).set(member.auth)
    expect(res.status).toBe(202)
    await queue.drain()
    const row = (await PodcastEpisode.findByPk(ep.id))!
    expect(row.get('status')).toBe('downloaded')
    const file = row.get('filePath') as string
    expect(file).toBe(path.join(podcastDir, 'Harbor Hours', '2026-12-03 - Second tide.mp3'))
    expect(readFileSync(file).equals(AUDIO)).toBe(true)
    const audio = await request(app).get(`/api/v2/podcasts/episodes/${ep.id}/audio`).set(member.auth)
    expect(audio.status).toBe(200)
    expect(audio.headers['content-type']).toMatch(/audio\/mpeg/)
    // Not downloaded: the player is sent to the feed's own file.
    const other = (await request(app).get(`/api/v2/podcasts/${harborId}`).set(member.auth)).body.episodes[0]
    const remote = await request(app).get(`/api/v2/podcasts/episodes/${other.id}/audio`).set(member.auth)
    expect(remote.status).toBe(302)
    expect(remote.headers.location).toBe(`${base}/audio/harbor/h3.mp3?ad=1`)
  })

  it('keeps library scans from adding downloaded episodes as books', async () => {
    const lib = await Library.findOne({ where: { type: 'podcasts' } })
    await scanLibrary(sequelize, lib!.get('id') as string)
    expect(await Work.count()).toBe(0)
  })

  it('gives the chapters and transcript a show publishes', async () => {
    const { episodes } = (await request(app).get(`/api/v2/podcasts/${harborId}`).set(guest.auth)).body as { episodes: { id: string; title: string; transcriptUrl: string | null }[] }
    const at = (title: string, what: string) => request(app).get(`/api/v2/podcasts/episodes/${episodes.find((e) => e.title === title)!.id}/${what}`)
    const chapters = await at('First light', 'chapters').set(guest.auth)
    expect(chapters.body).toEqual({ chapters: [{ title: 'Opening', start: 0, end: 30 }, { title: 'The bell', start: 30, end: null }] })
    const transcript = await at('First light', 'transcript').set(guest.auth)
    expect(transcript.body).toEqual({ cues: [{ start: 0, end: 2, speaker: 'Sam', text: 'Good morning.' }] })
    const missing = await at('Second tide', 'transcript').set(guest.auth)
    expect(missing.status).toBe(502)
    expect(missing.body.error).toContain('404')
    expect((await at('First light', 'transcript')).status).toBe(401)
    expect((await request(app).get('/api/v2/podcasts/episodes/00000000-0000-4000-8000-000000000000/chapters').set(guest.auth)).status).toBe(404)
  })

  it('saves each person their own place in an episode', async () => {
    const ep = (await request(app).get(`/api/v2/podcasts/${harborId}`).set(member.auth)).body.episodes[0]
    const saved = await request(app).post(`/api/v2/podcasts/episodes/${ep.id}/progress`).set(member.auth).send({ positionSec: 120, durationSec: 600 })
    expect(saved.body).toEqual({ positionSec: 120, durationSec: 600, finished: false })
    const inProgress = await request(app).get('/api/v2/podcasts/episodes/in-progress').set(member.auth)
    expect(inProgress.body.episodes.map((e: { id: string }) => e.id)).toEqual([ep.id])
    expect(inProgress.body.episodes[0]).toMatchObject({ podcastTitle: 'Harbor Hours', progress: { positionSec: 120 } })
    expect((await request(app).get('/api/v2/podcasts/episodes/in-progress').set(admin.auth)).body.episodes).toEqual([])
    await request(app).post(`/api/v2/podcasts/episodes/${ep.id}/progress`).set(member.auth).send({ finished: true })
    const heartbeat = await request(app).post(`/api/v2/podcasts/episodes/${ep.id}/progress`).set(member.auth).send({ positionSec: 125, finished: false })
    expect(heartbeat.body).toMatchObject({ positionSec: 0, finished: true })
    const list = await request(app).get('/api/v2/podcasts').set(member.auth)
    expect(list.body.podcasts.find((p: { id: string }) => p.id === harborId)).toMatchObject({ unplayed: 2, downloaded: 1 })
    const recent = await request(app).get('/api/v2/podcasts/episodes/recent').set(member.auth)
    expect(recent.body.episodes.map((e: { title: string }) => e.title)).toEqual(['Second tide', 'Lift off', 'First light'])
    // Played again from the start.
    expect((await request(app).delete(`/api/v2/podcasts/episodes/${ep.id}/progress`).set(member.auth)).status).toBe(204)
  })

  it('keeps how much of the start and end each follower skips', async () => {
    const url = `/api/v2/podcasts/${harborId}/skips`
    expect((await request(app).get(url).set(member.auth)).body).toEqual({ start: 0, end: 0 })
    expect((await request(app).put(url).set(member.auth).send({ start: 45, end: 20 })).body).toEqual({ start: 45, end: 20 })
    expect((await request(app).get(url).set(member.auth)).body).toEqual({ start: 45, end: 20 })
    // Someone who doesn't follow the show has nothing to skip, and nowhere to keep it.
    expect((await request(app).get(url).set(guest.auth)).body).toEqual({ start: 0, end: 0 })
    expect((await request(app).put(url).set(guest.auth).send({ start: 5, end: 0 })).status).toBe(400)
    expect((await request(app).put(url).set(member.auth).send({ start: -1, end: 0 })).status).toBe(400)
    expect((await request(app).put(url).set(member.auth).send({ start: 0, end: 601 })).status).toBe(400)
  })

  it('checks feeds for new episodes and downloads them when auto-download is on', async () => {
    const patched = await request(app).patch(`/api/v2/podcasts/${harborId}`).set(member.auth).send({ autoDownload: true, keepEpisodes: 2 })
    expect(patched.status).toBe(200)
    // Turning auto-download on takes the latest episode now.
    await queue.drain()
    expect((await PodcastEpisode.findOne({ where: { guid: 'h3' } }))!.get('status')).toBe('downloaded')
    episodesOf.harbor.push({ guid: 'h4', title: 'Fourth wave', date: day(9) })
    await Podcast.update({ nextCheckAt: new Date(0) }, { where: {} })
    await queue.enqueue(PODCAST_REFRESH_JOB, {})
    await queue.drain()
    const h4 = (await PodcastEpisode.findOne({ where: { guid: 'h4' } }))!
    expect(h4.get('status')).toBe('downloaded')
    // Keep 2: the oldest download (Second tide) is removed from the folder.
    const h2 = (await PodcastEpisode.findOne({ where: { guid: 'h2' } }))!
    expect(h2.get('status')).toBe('removed')
    expect(existsSync(path.join(podcastDir, 'Harbor Hours', '2026-12-03 - Second tide.mp3'))).toBe(false)
  })

  it('asks only for changes, and backs off a failing feed', async () => {
    notModified = true
    const before = (await PodcastEpisode.count())
    const res = await request(app).post(`/api/v2/podcasts/${harborId}/refresh`).set(member.auth)
    expect(res.status).toBe(200)
    await Podcast.update({ nextCheckAt: new Date(0) }, { where: { id: harborId } })
    await queue.enqueue(PODCAST_REFRESH_JOB, { podcastId: harborId })
    await queue.drain()
    expect(await PodcastEpisode.count()).toBe(before)

    const broken = await Podcast.create({ feedUrl: `${base}/feed-gone`, feedHash: 'x'.repeat(64), title: 'Gone', lastCheckedAt: new Date() })
    await queue.enqueue(PODCAST_REFRESH_JOB, {})
    await Podcast.update({ nextCheckAt: new Date(0) }, { where: { id: broken.get('id') } })
    await queue.enqueue(PODCAST_REFRESH_JOB, {})
    await queue.drain()
    await broken.reload()
    expect(broken.get('lastError')).toMatch(/404/)
    expect(broken.get('failures')).toBeGreaterThan(0)
    expect((broken.get('nextCheckAt') as Date).getTime()).toBeGreaterThan(Date.now() + 60 * 60_000)
    await broken.destroy()
  })

  it('removes downloads everyone has finished when asked to', async () => {
    await request(app).patch(`/api/v2/podcasts/${harborId}`).set(member.auth).send({ keepEpisodes: 0, removePlayed: true })
    const h4 = (await PodcastEpisode.findOne({ where: { guid: 'h4' } }))!
    await request(app).post(`/api/v2/podcasts/episodes/${h4.get('id')}/progress`).set(member.auth).send({ finished: true })
    await h4.reload()
    expect(h4.get('status')).toBe('removed')
    // Days rule: nothing published in the last week of the test calendar survives a 1-day rule far ahead.
    await request(app).patch(`/api/v2/podcasts/${harborId}`).set(member.auth).send({ removePlayed: false, keepDays: 3650 })
    expect(await applyRetention(harborId, new Date('2037-06-01'))).toBe(1)
    expect(await PodcastEpisode.count({ where: { podcastId: harborId, status: 'downloaded' } })).toBe(0)
    await request(app).patch(`/api/v2/podcasts/${harborId}`).set(member.auth).send({ keepDays: 0, autoDownload: false })
  })

  it('ignores episodes and validates settings', async () => {
    const h1 = (await PodcastEpisode.findOne({ where: { guid: 'h1' } }))!
    expect((await request(app).post(`/api/v2/podcasts/episodes/${h1.get('id')}/ignore`).set(member.auth).send({})).body.status).toBe('ignored')
    expect((await request(app).post(`/api/v2/podcasts/episodes/${h1.get('id')}/ignore`).set(member.auth).send({ ignored: false })).body.status).toBe('new')
    const bad = await request(app).patch(`/api/v2/podcasts/${harborId}`).set(member.auth).send({ checkEveryMinutes: 1 })
    expect(bad.status).toBe(400)
    expect((await request(app).patch(`/api/v2/podcasts/${harborId}`).set(guest.auth).send({ autoDownload: true })).status).toBe(403)
  })

  it('exports and imports OPML', async () => {
    const out = await request(app).get('/api/v2/podcasts/opml').set(member.auth)
    expect(out.headers['content-type']).toMatch(/opml/)
    const feeds = parseOpml(out.text)
    expect(feeds.map((f) => f.title)).toEqual(['Harbor Hours', 'Orbit Talk'])
    // The admin follows the same two and one new show, read later by the check job.
    const opml = buildOpml([...feeds.map((f) => ({ title: f.title!, feedUrl: f.feedUrl })), { title: 'New', feedUrl: `${base}/feed/fresh` }])
    const res = await request(app).post('/api/v2/podcasts/opml').set(admin.auth).set('Content-Type', 'text/x-opml').send(opml)
    expect(res.status).toBe(201)
    expect(res.body).toEqual({ added: 1, existing: 2, failed: [] })
    episodesOf.fresh = [{ guid: 'f1', title: 'Fresh start', date: day(4) }]
    await queue.drain()
    const fresh = await Podcast.findOne({ where: { feedUrl: `${base}/feed/fresh` } })
    expect(fresh!.get('title')).toBe('Orbit Talk')
    expect(await PodcastEpisode.count({ where: { podcastId: fresh!.get('id') } })).toBe(1)
    expect((await request(app).post('/api/v2/podcasts/opml').set(guest.auth).send({ opml })).status).toBe(403)
    expect((await request(app).post('/api/v2/podcasts/opml').set(admin.auth).send({ opml: '<opml><body/></opml>' })).status).toBe(400)
  })

  it('searches the directory and marks shows already followed', async () => {
    const res = await request(app).get('/api/v2/podcasts/search?q=harbor').set(member.auth)
    expect(res.status).toBe(200)
    expect(res.body.directory).toBe('apple')
    expect(res.body.results).toHaveLength(1)
    expect(res.body.results[0]).toMatchObject({ title: 'Harbor Hours', subscribed: true, podcastId: harborId, categories: ['Books'], episodeCount: 3 })
    expect((await request(app).put('/api/v2/podcasts/settings').set(member.auth).send({ directory: 'off' })).status).toBe(403)
    expect((await request(app).put('/api/v2/podcasts/settings').set(admin.auth).send({ directory: 'podcastindex' })).status).toBe(400)
    expect((await request(app).put('/api/v2/podcasts/settings').set(admin.auth).send({ directory: 'off' })).body.directory).toBe('off')
    expect((await request(app).get('/api/v2/podcasts/search?q=harbor').set(member.auth)).body.results).toEqual([])
    await request(app).put('/api/v2/podcasts/settings').set(admin.auth).send({ directory: 'apple' })
  })

  it('lets each person hide podcasts', async () => {
    expect((await request(app).get('/api/v2/podcasts/preferences').set(guest.auth)).body).toEqual({ enabled: true })
    expect((await request(app).put('/api/v2/podcasts/preferences').set(guest.auth).send({ enabled: false })).body).toEqual({ enabled: false })
    expect((await request(app).get('/api/v2/podcasts').set(guest.auth)).body.enabled).toBe(false)
    expect((await request(app).get('/api/v2/podcasts').set(member.auth)).body.enabled).toBe(true)
  })

  it('lets admins remove a show with its downloads', async () => {
    const ep = (await PodcastEpisode.findOne({ where: { guid: 'h1' } }))!
    await request(app).post(`/api/v2/podcasts/episodes/${ep.get('id')}/download`).set(member.auth)
    await queue.drain()
    const file = (await ep.reload()).get('filePath') as string
    expect(existsSync(file)).toBe(true)
    expect((await request(app).delete(`/api/v2/podcasts/${harborId}`).set(member.auth)).status).toBe(403)
    expect((await request(app).delete(`/api/v2/podcasts/${harborId}?files=1`).set(admin.auth)).status).toBe(204)
    expect(existsSync(file)).toBe(false)
    expect(await PodcastEpisode.count({ where: { podcastId: harborId } })).toBe(0)
  })
})

describe('podcast library folder', () => {
  it('explains when there is nowhere to put downloads', async () => {
    const lib = await Library.findOne({ where: { type: 'podcasts' } })
    const folders = lib!.get('folders')
    lib!.set('folders', [])
    await lib!.save()
    const show = await request(app).post('/api/v2/podcasts').set(member.auth).send({ feedUrl: `${base}/feed/harbor` })
    const ep = (await request(app).get(`/api/v2/podcasts/${show.body.id}`).set(member.auth)).body.episodes[0]
    await request(app).post(`/api/v2/podcasts/episodes/${ep.id}/download`).set(member.auth)
    await queue.drain()
    const row = (await PodcastEpisode.findByPk(ep.id))!
    expect(row.get('error')).toMatch(/No podcasts library/)
    lib!.set('folders', folders)
    await lib!.save()
    mkdirSync(podcastDir, { recursive: true })
    writeFileSync(path.join(podcastDir, '.keep'), '')
  })
})
