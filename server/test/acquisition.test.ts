import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { MP3_TO_M4B_SETTING } from '../src/acquisition/import.js'
import { MASK } from '../src/acquisition/secrets.js'
import { defineAcquisitionJobs, FEED_JOB, MONITOR_JOB } from '../src/acquisition/jobs.js'
import { createApp } from '../src/app.js'
import { JobQueue } from '../src/jobs/queue.js'
import { addWork } from '../src/library/catalog.js'
import {
  BlocklistEntry,
  BookRequest,
  Download,
  File,
  Holding,
  IndexerConnection,
  Library,
  Setting,
  WantedItem,
  Work
} from '../src/model/index.js'
import { BUILTIN_PLUGINS } from '../src/plugins/builtin/index.js'
import { PluginHost } from '../src/plugins/host.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'
import { makeEpub } from './helpers/epub.js'

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0

// A fake indexer, download client and Prowlarr in one small HTTP server.
const downloads = tempDir('acq-downloads')
const torrents = new Map<string, { name: string; state: string; progress: number }>()
const added: string[] = []
let base = ''

interface Item {
  title: string
  hash: string
  size: number
  seeders: number
  /** What the fake client writes when this torrent is added. */
  files: () => Record<string, Uint8Array | Buffer>
}

const epub = (title: string, author = 'Mira Vale', language = 'en') => Buffer.from(makeEpub(title, undefined, false, author, language))
const hash = (c: string) => c.repeat(40)

function tone(seconds: number) {
  const out = path.join(tempDir('tone'), 'tone.mp3')
  spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`, '-c:a', 'libmp3lame', '-b:a', '64k', out])
  return existsSync(out) ? out : ''
}

const ITEMS: Item[] = [
  { title: 'Mira Vale - Salt and Starlight (2026) [EPUB] Retail', hash: hash('a'), size: 2_000_000, seeders: 12, files: () => ({ 'Salt and Starlight.epub': epub('Salt and Starlight') }) },
  { title: 'Mira Vale - Salt and Starlight [MOBI]', hash: hash('b'), size: 2_000_000, seeders: 50, files: () => ({ 'salt.mobi': Buffer.from('mobi') }) },
  { title: 'Mira Vale - Salt and Starlight [EPUB] German', hash: hash('c'), size: 2_000_000, seeders: 80, files: () => ({ 'salz.epub': epub('Salz und Sternenlicht', 'Mira Vale', 'de') }) },
  // The EPUB inside is a different book: the import check must catch it.
  { title: 'Mira Vale - Night Ferry [EPUB]', hash: hash('d'), size: 1_000_000, seeders: 30, files: () => ({ 'Night Ferry.epub': epub('A Completely Different Book', 'Someone Else') }) },
  { title: 'Mira Vale - Night Ferry [AZW3]', hash: hash('e'), size: 1_000_000, seeders: 3, files: () => ({ 'Night Ferry.azw3': Buffer.from('azw3 bytes') }) },
  {
    title: 'Mira Vale - Salt and Starlight (Unabridged) [MP3] 64kbps',
    hash: hash('f'),
    size: 50_000_000,
    seeders: 7,
    files: () => {
      if (!hasFfmpeg) return {}
      const t = readFile(tone(3))
      return { '01 Opening.mp3': t, '02 Closing.mp3': t }
    }
  },
  { title: 'Mira Vale - Feed Book [EPUB]', hash: hash('9'), size: 1_000_000, seeders: 5, files: () => ({ 'Feed Book.epub': epub('Feed Book') }) }
]

const readFile = (p: string) => (p ? readFileSync(p) : Buffer.alloc(0))

function rss(items: Item[]) {
  return `<?xml version="1.0"?><rss xmlns:torznab="http://torznab.com/schemas/2015/feed"><channel>${items
    .map(
      (i) =>
        `<item><title>${i.title}</title><guid>${base}/t/${i.hash}</guid><link>magnet:?xt=urn:btih:${i.hash}&amp;dn=x</link><size>${i.size}</size>` +
        `<torznab:attr name="seeders" value="${i.seeders}"/><torznab:attr name="peers" value="${i.seeders + 1}"/><torznab:attr name="infohash" value="${i.hash}"/></item>`
    )
    .join('')}</channel></rss>`
}

async function body(req: IncomingMessage) {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

let server: Server
async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', base)
  const send = (status: number, text: string, type = 'text/plain', headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'Content-Type': type, ...headers })
    res.end(text)
  }
  if (url.pathname === '/torznab/api') {
    if (url.searchParams.get('apikey') !== 'ix-key') return send(200, '<error code="100" description="Invalid API key"/>', 'application/xml')
    if (url.searchParams.get('t') === 'caps') return send(200, '<caps><categories><category id="7000" name="Books"><subcat id="7020" name="EBook"/></category></categories></caps>', 'application/xml')
    const q = (url.searchParams.get('q') ?? '').toLowerCase()
    const words = q.split(/\s+/).filter(Boolean)
    // Without a query this is the feed of newest releases.
    const hits = q ? ITEMS.filter((i) => i.title !== 'Mira Vale - Feed Book [EPUB]' && words.every((w) => i.title.toLowerCase().includes(w))) : ITEMS.slice(-1)
    return send(200, rss(hits), 'application/rss+xml')
  }
  if (url.pathname.startsWith('/qbit/api/v2/')) {
    const p = url.pathname.slice('/qbit/api/v2'.length)
    if (p === '/auth/login') {
      const form = new URLSearchParams(await body(req))
      if (form.get('password') !== 'secret-pass') return send(200, 'Fails.')
      return send(200, 'Ok.', 'text/plain', { 'Set-Cookie': 'SID=abc123; HttpOnly; path=/' })
    }
    if (!req.headers.cookie?.includes('SID=abc123')) return send(403, 'Forbidden')
    if (p === '/app/version') return send(200, 'v5.0.0')
    if (p === '/torrents/add') {
      const raw = await body(req)
      const magnet = /magnet:\?xt=urn:btih:([a-f0-9]{40})/.exec(raw)
      if (!magnet) return send(200, 'Fails.')
      const item = ITEMS.find((i) => i.hash === magnet[1])!
      const dir = path.join(downloads, item.hash)
      mkdirSync(dir, { recursive: true })
      for (const [name, data] of Object.entries(item.files())) writeFileSync(path.join(dir, name), data)
      torrents.set(item.hash, { name: item.hash, state: 'downloading', progress: 0.5 })
      added.push(item.hash)
      return send(200, 'Ok.')
    }
    if (p === '/torrents/info') {
      const wanted = (url.searchParams.get('hashes') ?? '').split('|')
      const list = wanted
        .filter((h) => torrents.has(h))
        .map((h) => {
          const t = torrents.get(h)!
          return { hash: h, state: t.state, progress: t.progress, save_path: '/remote/downloads', content_path: `/remote/downloads/${t.name}`, name: t.name }
        })
      return send(200, JSON.stringify(list), 'application/json')
    }
    if (p === '/torrents/delete') return send(200, '')
  }
  if (url.pathname === '/prowlarr/api/v1/indexer') {
    if (req.headers['x-api-key'] !== 'pr-key') return send(401, 'no')
    return send(200, JSON.stringify([{ id: 1, name: 'Tracker One', protocol: 'torrent', enable: true }, { id: 2, name: 'News One', protocol: 'usenet', enable: false }]), 'application/json')
  }
  send(404, 'not found')
}

/** Finishes every fake torrent, as if the download completed and is now seeding. */
function finishAll() {
  for (const t of torrents.values()) Object.assign(t, { state: 'uploading', progress: 1 })
}

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let admin: Awaited<ReturnType<typeof userWithToken>>
let member: Awaited<ReturnType<typeof userWithToken>>
let requester: Awaited<ReturnType<typeof userWithToken>>
let guest: Awaited<ReturnType<typeof userWithToken>>
const pluginsDir = tempDir('acq-plugins')
const books = tempDir('acq-books')
const audio = tempDir('acq-audio')
const host = new PluginHost({ folder: pluginsDir, builtins: BUILTIN_PLUGINS, timeoutMs: 15_000 })
const queue = new JobQueue()

beforeAll(async () => {
  server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  sequelize = await freshDatabase()
  // A metadata provider that knows one author's books: an old one, a new one and an upcoming one.
  mkdirSync(path.join(pluginsDir, 'test.catalogue'))
  writeFileSync(
    path.join(pluginsDir, 'test.catalogue', 'manifest.json'),
    JSON.stringify({ id: 'test.catalogue', name: 'Test catalogue', version: '1.0.0', sdk: 1, provides: ['metadata-provider'], permissions: [] })
  )
  writeFileSync(
    path.join(pluginsDir, 'test.catalogue', 'index.js'),
    `export default { register(api) { api.register('metadata-provider', { async search(q) {
      if (q.author === 'Mira Vale') return [
        { title: 'The Lantern Orchard', authors: ['Mira Vale'], publishedDate: '2019' },
        { title: 'Salt and Starlight', authors: ['Mira Vale'], publishedDate: '2026-02-10', isbn: '9780000000002' },
        { title: 'Glass Tide', authors: ['Mira Vale'], publishedDate: '${new Date().getFullYear() + 1}-05-01', series: [{ name: 'Tides', position: '2' }] },
        { title: 'Borrowed Name', authors: ['Someone Else'], publishedDate: '2026-03-01' }
      ]
      if (q.title) return [{ title: q.title, authors: ['Ada Example'], isbn: '9780000000019', confidence: 0.9 }]
      return []
    } }) } }`
  )
  await host.discover()
  await host.enable('test.catalogue', [])
  // Keep the tests off the internet.
  await host.disable('builtin.open-library')
  await host.disable('builtin.google-books')
  await host.disable('builtin.audible-catalog')
  defineAcquisitionJobs(queue, sequelize, host, () => ['test.catalogue'], { reschedule: false })
  app = createApp(sequelize, { queue, plugins: host })
  admin = await userWithToken('acq-admin')
  member = await userWithToken('acq-member', 'user')
  requester = await userWithToken('acq-requester', 'user')
  requester.user.set('role', 'requester')
  await requester.user.save()
  guest = await userWithToken('acq-guest', 'guest')
  await Library.create({ name: 'Books', type: 'books', folders: [books] })
  await Library.create({ name: 'Audiobooks', type: 'audiobooks', folders: [audio] })
})
afterAll(async () => {
  await host.close()
  await new Promise((r) => server.close(r))
  await sequelize.close()
})

describe('connections', () => {
  it('lists the built-in indexer and client types', async () => {
    const ix = await request(app).get('/api/v2/acquisition/indexers/types').set(admin.auth)
    expect(ix.body.types.map((t: { pluginId: string }) => t.pluginId)).toEqual(expect.arrayContaining(['builtin.torznab', 'builtin.newznab', 'builtin.slskd']))
    const cl = await request(app).get('/api/v2/acquisition/clients/types').set(admin.auth)
    expect(cl.body.types.map((t: { pluginId: string }) => t.pluginId)).toEqual(
      expect.arrayContaining(['builtin.qbittorrent', 'builtin.transmission', 'builtin.deluge', 'builtin.sabnzbd', 'builtin.nzbget', 'builtin.slskd', 'builtin.real-debrid'])
    )
    expect((await request(app).get('/api/v2/acquisition/indexers').set(member.auth)).status).toBe(403)
  })

  it('adds an indexer and a client, keeps their secrets encrypted and tests them', async () => {
    const bad = await request(app).post('/api/v2/acquisition/indexers').set(admin.auth).send({ pluginId: 'builtin.torznab', name: 'Test', settings: {} })
    expect(bad.status).toBe(400)
    const ix = await request(app)
      .post('/api/v2/acquisition/indexers')
      .set(admin.auth)
      .send({ pluginId: 'builtin.torznab', name: 'Test indexer', settings: { url: `${base}/torznab`, apiKey: 'wrong' } })
    expect(ix.status).toBe(201)
    expect(ix.body.settings.apiKey).toBe(MASK)
    const failing = await request(app).post(`/api/v2/acquisition/indexers/${ix.body.id}/test`).set(admin.auth)
    expect(failing.body).toMatchObject({ ok: false })
    expect(failing.body.message).toContain('Invalid API key')
    await request(app).put(`/api/v2/acquisition/indexers/${ix.body.id}`).set(admin.auth).send({ settings: { url: `${base}/torznab`, apiKey: 'ix-key' } })
    const ok = await request(app).post(`/api/v2/acquisition/indexers/${ix.body.id}/test`).set(admin.auth)
    expect(ok.body).toMatchObject({ ok: true })
    expect(ok.body.categories).toContainEqual({ id: 7020, name: 'Books/EBook' })
    const raw = (await IndexerConnection.findByPk(ix.body.id))!.get('settings') as { apiKey: string }
    expect(raw.apiKey.startsWith('enc:v1:')).toBe(true)
    // Saving with the mask keeps the stored key.
    await request(app).put(`/api/v2/acquisition/indexers/${ix.body.id}`).set(admin.auth).send({ name: 'Test indexer', settings: { url: `${base}/torznab`, apiKey: MASK } })
    expect((await request(app).post(`/api/v2/acquisition/indexers/${ix.body.id}/test`).set(admin.auth)).body.ok).toBe(true)

    const client = await request(app)
      .post('/api/v2/acquisition/clients')
      .set(admin.auth)
      .send({ pluginId: 'builtin.qbittorrent', name: 'Torrents', settings: { url: `${base}/qbit`, username: 'admin', password: 'secret-pass' }, remotePath: '/remote/downloads', localPath: downloads, category: 'books' })
    expect(client.status).toBe(201)
    expect(client.body).toMatchObject({ protocols: ['torrent'], remotePath: '/remote/downloads', settings: { password: MASK } })
    expect((await request(app).post(`/api/v2/acquisition/clients/${client.body.id}/test`).set(admin.auth)).body).toMatchObject({ ok: true, message: 'qBittorrent v5.0.0' })
  })

  it('copies indexers from Prowlarr', async () => {
    const r = await request(app).post('/api/v2/acquisition/prowlarr-sync').set(admin.auth).send({ url: `${base}/prowlarr`, apiKey: 'pr-key' })
    expect(r.body).toEqual({ added: 2, updated: 0, total: 2 })
    const again = await request(app).post('/api/v2/acquisition/prowlarr-sync').set(admin.auth).send({ url: `${base}/prowlarr`, apiKey: 'pr-key' })
    expect(again.body).toEqual({ added: 0, updated: 2, total: 2 })
    const list = (await request(app).get('/api/v2/acquisition/indexers').set(admin.auth)).body.indexers as { name: string; pluginId: string; enabled: boolean }[]
    expect(list.find((i) => i.name === 'Tracker One (Prowlarr)')).toMatchObject({ pluginId: 'builtin.torznab', enabled: true })
    expect(list.find((i) => i.name === 'News One (Prowlarr)')).toMatchObject({ pluginId: 'builtin.newznab', enabled: false })
    // The fake Prowlarr has no per-indexer endpoints; keep them out of the searches below.
    await IndexerConnection.destroy({ where: { name: ['Tracker One (Prowlarr)', 'News One (Prowlarr)'] } })
  })
})

describe('following an author through to the shelf', () => {
  it('finds a new book, downloads it, checks it and files it with no manual step', async () => {
    const follow = await request(app).post('/api/v2/acquisition/follows').set(member.auth).send({ kind: 'author', name: 'Mira Vale', formats: ['ebook'], since: '2026-01-01' })
    expect(follow.status).toBe(201)
    await queue.drain()

    const wanted = (await request(app).get('/api/v2/acquisition/wanted?status=wanted,upcoming,grabbed').set(member.auth)).body.wanted as { title: string; status: string; releaseDate: string }[]
    expect(wanted.map((w) => [w.title, w.status]).sort()).toEqual([
      ['Glass Tide', 'upcoming'],
      ['Salt and Starlight', 'grabbed']
    ])
    expect(added).toEqual([hash('a')]) // The retail EPUB beat the MOBI and the German EPUB.

    // Wanted-only books stay off the library pages.
    const titles = (await request(app).get('/api/v2/works').set(member.auth)).body.works.map((w: { title: string }) => w.title)
    expect(titles).not.toContain('Glass Tide')

    finishAll()
    await queue.enqueue(MONITOR_JOB)
    await queue.drain()

    const download = (await Download.findOne({ where: { guid: `${base}/t/${hash('a')}` } }))!
    expect(download.get('status')).toBe('imported')
    expect((download.get('report') as { checks: { name: string; ok: boolean }[] }).checks).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'title', ok: true }), expect.objectContaining({ name: 'language', ok: true })])
    )
    const target = path.join(books, 'Mira Vale', 'Salt and Starlight', 'Salt and Starlight.epub')
    expect(existsSync(target)).toBe(true)
    // Hard-linked, so the torrent keeps seeding from the same data.
    expect(statSync(target).nlink).toBe(2)
    const holding = (await Holding.findByPk(download.get('holdingId') as string, { include: [{ model: File, as: 'files' }] }))!
    expect((holding.get('files') as File[]).map((f) => f.get('path'))).toEqual([target])
    const w = await WantedItem.findOne({ where: { status: 'imported' } })
    const work = (await Work.findByPk(w!.get('workId') as string))!
    expect(work.get('status')).toBe('available')
    const listed = (await request(app).get('/api/v2/works').set(member.auth)).body.works.map((x: { title: string }) => x.title)
    expect(listed).toContain('Salt and Starlight')
  })

  it('shows the release calendar and a private iCal feed', async () => {
    const cal = await request(app).get('/api/v2/acquisition/calendar?from=2026-01-01&to=2100-01-01').set(member.auth)
    expect(cal.body.entries.map((e: { title: string }) => e.title)).toEqual(['Salt and Starlight', 'Glass Tide'])
    const link = await request(app).post('/api/v2/acquisition/calendar/link').set(member.auth).send({})
    const again = await request(app).post('/api/v2/acquisition/calendar/link').set(member.auth).send({})
    expect(new URL(again.body.url).search).toBe(new URL(link.body.url).search)
    const ics = await request(app).get(new URL(link.body.url).pathname + new URL(link.body.url).search)
    expect(ics.status).toBe(200)
    expect(ics.headers['content-type']).toContain('text/calendar')
    expect(ics.text).toContain('SUMMARY:Glass Tide by Mira Vale (ebook)')
    expect((await request(app).get('/api/v2/acquisition/calendar.ics?token=not-a-real-token-at-all')).status).toBe(404)
  })
})

describe('interactive search and failed imports', () => {
  it('blocklists a release whose file is a different book and grabs the next one', async () => {
    const work = await addWork(sequelize, { title: 'Night Ferry', contributors: [{ name: 'Mira Vale', role: 'author' }] })
    const wanted = await request(app).post('/api/v2/acquisition/wanted').set(member.auth).send({ workId: work.get('id'), format: 'ebook', search: false })
    expect(wanted.body.status).toBe('wanted')
    const results = await request(app).get(`/api/v2/acquisition/wanted/${wanted.body.id}/releases`).set(member.auth)
    const releases = results.body.releases as { key: string; title: string; rejections: string[]; score: number }[]
    expect(releases.map((r) => r.title)).toEqual(['Mira Vale - Night Ferry [EPUB]', 'Mira Vale - Night Ferry [AZW3]'])
    expect(releases.every((r) => !r.rejections.length)).toBe(true)
    expect((await request(app).post(`/api/v2/acquisition/wanted/${wanted.body.id}/grab`).set(member.auth).send({ key: 'nope' })).status).toBe(400)
    const grabbed = await request(app).post(`/api/v2/acquisition/wanted/${wanted.body.id}/grab`).set(member.auth).send({ key: releases[0].key })
    expect(grabbed.status).toBe(201)

    finishAll()
    await queue.enqueue(MONITOR_JOB)
    await queue.drain() // monitor, failed import, new search, grab of the AZW3
    const first = (await Download.findByPk(grabbed.body.id))!
    expect(first.get('status')).toBe('failed')
    expect(first.get('error')).toContain('A Completely Different Book')
    expect(await BlocklistEntry.count({ where: { guid: `${base}/t/${hash('d')}` } })).toBe(1)
    expect(added).toContain(hash('e'))

    finishAll()
    await queue.enqueue(MONITOR_JOB)
    await queue.drain()
    expect((await WantedItem.findByPk(wanted.body.id))!.get('status')).toBe('imported')
    expect(existsSync(path.join(books, 'Mira Vale', 'Night Ferry', 'Night Ferry.azw3'))).toBe(true)

    const again = await request(app).get(`/api/v2/acquisition/wanted/${wanted.body.id}/releases`).set(member.auth)
    expect(again.body.releases.find((r: { title: string }) => r.title.endsWith('[EPUB]')).rejections).toContain('On the blocklist')
  })

  it.skipIf(!hasFfmpeg)('joins MP3 tracks into a tagged M4B with chapters', async () => {
    await Setting.upsert({ key: MP3_TO_M4B_SETTING, value: 'true' })
    const salt = (await Work.findOne({ where: { title: 'Salt and Starlight' } }))!
    const wanted = await request(app).post('/api/v2/acquisition/wanted').set(member.auth).send({ workId: salt.get('id'), format: 'audiobook' })
    expect(wanted.status).toBe(201)
    await queue.drain()
    expect(added).toContain(hash('f'))
    finishAll()
    await queue.enqueue(MONITOR_JOB)
    await queue.drain()
    const d = (await Download.findOne({ where: { guid: `${base}/t/${hash('f')}` } }))!
    expect(d.get('error')).toBeNull()
    expect(d.get('status')).toBe('imported')
    const report = d.get('report') as { method: string; files: string[]; checks: { name: string; ok: boolean | null }[] }
    expect(report.method).toBe('converted')
    expect(report.checks.find((c) => c.name === 'decode')?.ok).toBe(true)
    const m4b = report.files[0]
    expect(path.relative(audio, m4b)).toBe(path.join('Mira Vale', 'Salt and Starlight', 'Salt and Starlight.m4b'))
    const probe = spawnSync('ffprobe', ['-v', 'error', '-show_chapters', '-show_entries', 'format=duration:format_tags=title,artist', '-of', 'json', m4b], { encoding: 'utf8' })
    const info = JSON.parse(probe.stdout) as { chapters: unknown[]; format: { duration: string; tags: { title: string; artist: string } } }
    expect(info.chapters).toHaveLength(2)
    expect(Number(info.format.duration)).toBeGreaterThan(5)
    expect(info.format.tags).toMatchObject({ title: 'Salt and Starlight', artist: 'Mira Vale' })
    // The ebook copy is still there; the work now has both formats.
    const editions = (await request(app).get(`/api/v2/works/${salt.get('id')}`).set(member.auth)).body.editions.map((e: { format: string }) => e.format).sort()
    expect(editions).toEqual(['audiobook', 'ebook'])
  })

  it('grabs from the indexer feed between searches', async () => {
    const work = await addWork(sequelize, { title: 'Feed Book', contributors: [{ name: 'Mira Vale', role: 'author' }] })
    await request(app).post('/api/v2/acquisition/wanted').set(member.auth).send({ workId: work.get('id'), format: 'ebook', search: false })
    await queue.enqueue(FEED_JOB)
    await queue.drain()
    expect(added).toContain(hash('9'))
  })

  it('lists downloads and removes one with its release blocklisted', async () => {
    const list = await request(app).get('/api/v2/acquisition/downloads').set(member.auth)
    expect(list.body.downloads.length).toBeGreaterThanOrEqual(4)
    const feed = list.body.downloads.find((d: { title: string }) => d.title.includes('Feed Book'))
    expect(feed.status).toBe('sent')
    expect((await request(app).delete(`/api/v2/acquisition/downloads/${feed.id}?blocklist=1`).set(member.auth)).status).toBe(204)
    expect((await Download.findByPk(feed.id))!.get('status')).toBe('removed')
    expect(await BlocklistEntry.count({ where: { title: 'Mira Vale - Feed Book [EPUB]' } })).toBe(1)
  })
})

describe('requests', () => {
  it('lets a requester ask, within a quota, and an admin approve or decline', async () => {
    await request(app).put('/api/v2/acquisition/settings').set(admin.auth).send({ quota: { limit: 2, days: 7 } })
    const lookup = await request(app).get('/api/v2/requests/lookup?q=Harbor%20Lights').set(requester.auth)
    expect(lookup.body.candidates[0]).toMatchObject({ title: 'Harbor Lights', authors: ['Ada Example'] })
    const first = await request(app).post('/api/v2/requests').set(requester.auth).send({ format: 'ebook', title: 'Harbor Lights', candidate: lookup.body.candidates[0] })
    expect(first.status).toBe(201)
    expect(first.body).toMatchObject({ status: 'pending', author: 'Ada Example', isbn: '9780000000019', username: 'acq-requester' })
    // Asking twice returns the same request.
    const dupe = await request(app).post('/api/v2/requests').set(requester.auth).send({ format: 'ebook', title: 'harbor lights' })
    expect(dupe.body.id).toBe(first.body.id)
    const second = await request(app).post('/api/v2/requests').set(requester.auth).send({ format: 'audiobook', title: 'Quiet Valley', author: 'Ada Example' })
    expect(second.body.status).toBe('pending')
    const third = await request(app).post('/api/v2/requests').set(requester.auth).send({ format: 'ebook', title: 'One Too Many' })
    expect(third.status).toBe(400)
    expect(third.body.error).toContain('used all 2 requests')
    expect((await request(app).post('/api/v2/requests').set(guest.auth).send({ format: 'ebook', title: 'Nope' })).status).toBe(400)
    expect((await request(app).post(`/api/v2/requests/${first.body.id}/approve`).set(requester.auth)).status).toBe(403)

    const mine = await request(app).get('/api/v2/requests').set(requester.auth)
    expect(mine.body.quota).toMatchObject({ limit: 2, used: 2, left: 0 })
    const approved = await request(app).post(`/api/v2/requests/${first.body.id}/approve`).set(admin.auth).send({})
    expect(approved.body.status).toBe('approved')
    const wanted = (await WantedItem.findByPk(approved.body.wantedId))!
    expect(wanted.get('requestId')).toBe(first.body.id)
    const declined = await request(app).post(`/api/v2/requests/${second.body.id}/decline`).set(admin.auth).send({ reply: 'Not out as an audiobook yet' })
    expect(declined.body).toMatchObject({ status: 'declined', reply: 'Not out as an audiobook yet' })
    expect((await WantedItem.findByPk(declined.body.wantedId ?? '00000000-0000-4000-8000-000000000000'))?.get('status') ?? 'none').toBe('none')
    // A declined request doesn't count against the quota.
    expect((await request(app).get('/api/v2/requests').set(requester.auth)).body.quota.left).toBe(1)
    const all = await request(app).get('/api/v2/requests?all=1').set(admin.auth)
    expect(all.body.requests).toHaveLength(2)
    await queue.drain() // The approved request's search finds nothing; it stays wanted.
    expect((await WantedItem.findByPk(approved.body.wantedId))!.get('status')).toBe('wanted')
  })

  it('approves members at once and answers straight away when the book is already here', async () => {
    const here = await request(app).post('/api/v2/requests').set(member.auth).send({ format: 'ebook', title: 'Salt and Starlight', author: 'Mira Vale' })
    expect(here.body.status).toBe('available')
    const r = await request(app).post('/api/v2/requests').set(member.auth).send({ format: 'comic', title: 'Harbor Tales', author: 'Ada Example' })
    expect(r.body.status).toBe('approved')
    const withdrawn = await request(app).post('/api/v2/requests').set(requester.auth).send({ format: 'comic', title: 'Withdraw Me' })
    expect((await request(app).delete(`/api/v2/requests/${withdrawn.body.id}`).set(member.auth)).status).toBe(403)
    expect((await request(app).delete(`/api/v2/requests/${withdrawn.body.id}`).set(requester.auth)).status).toBe(204)
    expect(await BookRequest.count({ where: { title: 'Withdraw Me' } })).toBe(0)
  })
})

describe('quality profiles and follows', () => {
  it('saves profiles, one default per kind', async () => {
    const a = await request(app).post('/api/v2/acquisition/profiles').set(admin.auth).send({ name: 'EPUB only', kind: 'ebook', isDefault: true, rules: { formats: ['epub'], forbidden: ['sample'] } })
    expect(a.status).toBe(201)
    expect(a.body.rules).toMatchObject({ formats: ['epub'], forbidden: ['sample'] })
    const b = await request(app).post('/api/v2/acquisition/profiles').set(admin.auth).send({ name: 'Anything', kind: 'ebook', isDefault: true, rules: { formats: ['epub', 'pdf'] } })
    const list = (await request(app).get('/api/v2/acquisition/profiles').set(member.auth)).body.profiles as { id: string; isDefault: boolean }[]
    expect(list.filter((p) => p.isDefault).map((p) => p.id)).toEqual([b.body.id])
    expect((await request(app).post('/api/v2/acquisition/profiles').set(admin.auth).send({ name: 'Empty', kind: 'ebook', rules: { formats: [] } })).status).toBe(400)
  })

  it('keeps custom formats and delays, and refuses bad patterns', async () => {
    const rules = { formats: ['m4b'], customFormats: [{ name: 'Graphic Audio', pattern: 'graphic\\s*audio', score: -30 }, { name: 'Sample', pattern: '\\bsample\\b', score: 0, reject: true }], delay: { torrent: 60, usenet: '', bypassScore: 150 } }
    const ok = await request(app).post('/api/v2/acquisition/profiles').set(admin.auth).send({ name: 'Narrated', kind: 'audiobook', rules })
    expect(ok.status).toBe(201)
    expect(ok.body.rules.customFormats).toEqual([
      { name: 'Graphic Audio', pattern: 'graphic\\s*audio', score: -30 },
      { name: 'Sample', pattern: '\\bsample\\b', score: 0, reject: true }
    ])
    expect(ok.body.rules.delay).toEqual({ torrent: 60, bypassScore: 150 })
    const bad = await request(app).post('/api/v2/acquisition/profiles').set(admin.auth).send({ name: 'Broken', kind: 'audiobook', rules: { formats: ['m4b'], customFormats: [{ name: 'Oops', pattern: '(unclosed', score: 5 }] } })
    expect(bad.status).toBe(400)
    expect(bad.body.error).toContain('Oops')
    await request(app).delete(`/api/v2/acquisition/profiles/${ok.body.id}`).set(admin.auth)
  })

  it('stops wanting books when their follow is removed', async () => {
    const follows = (await request(app).get('/api/v2/acquisition/follows').set(member.auth)).body.follows
    expect(follows).toHaveLength(1)
    expect((await request(app).delete(`/api/v2/acquisition/follows/${follows[0].id}`).set(member.auth)).status).toBe(204)
    const upcoming = await WantedItem.findAll({ where: { followId: follows[0].id } })
    expect(upcoming.map((w) => w.get('status')).sort()).toEqual(['ignored', 'imported'])
  })
})
