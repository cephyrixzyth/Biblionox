/**
 * Round trips between Biblionox and real reader software. KOReader runs for real (its own
 * OPDS browser, progress sync plugin, crengine renderer and the Biblionox plugin, driven
 * without a screen by koreader/driver.lua); the Kobo is a protocol-faithful stand-in (see
 * helpers/kobo-device.ts). The server listens on loopback only.
 *
 * Needs an unpacked KOReader in KOREADER_DIR (CI fetches the latest release), so it's skipped
 * when that isn't set.
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { strFromU8, unzipSync } from 'fflate'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { hashPassword, issueToken, resetSigningKeyCache } from '../src/auth/index.js'
import { createSequelize } from '../src/db/index.js'
import { migrator } from '../src/db/migrate.js'
import { addWork } from '../src/library/catalog.js'
import { latestProgress } from '../src/library/progress.js'
import { File, initModels, KosyncProgress, Library, User } from '../src/model/index.js'
import { hashAllFiles, partialMd5 } from '../src/sync/document-hash.js'
import { placeForKoreader } from '../src/sync/place/index.js'
import { makeEpub } from './helpers/epub.js'
import { KoboDevice, type KoboState } from './helpers/kobo-device.js'

const KOREADER_DIR = process.env.KOREADER_DIR
const here = path.dirname(fileURLToPath(import.meta.url))
const DRIVER = path.join(here, 'koreader', 'driver.lua')
const PLUGINS = path.resolve(here, '..', '..', 'clients', 'koreader')

const TITLES = ['Quiet Harbor', 'Café Lantern', 'Salt Road'] as const
const PASSWORD = 'reader password'

/** A book long enough that positions mean something: 12 chapters of distinct sentences. */
function longBook(title: string) {
  const chapters = Array.from({ length: 12 }, (_, c) =>
    Array.from({ length: 40 }, (_, p) => `In chapter ${c + 1}, paragraph ${p + 1} of ${title}, the tide came in slowly. Nobody on the pier said a word about it.`).join('</p><p>')
  )
  return makeEpub(title, chapters, true, 'Ada Example')
}

/** KOReader versions differ on writing "p[1]" or "p" for a first sibling; both mean the same place. */
const firstIndexes = (p: string | null) => p?.replace(/\[1\]/g, '')

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')

interface KoResult {
  steps: Record<string, any>[] // eslint-disable-line @typescript-eslint/no-explicit-any
  messages: string[]
  error?: string
}

/** Runs KOReader with one simulated device's settings home. */
function koreader(home: string, steps: Record<string, unknown>[], profile: Record<string, unknown> = {}): Promise<KoResult> {
  mkdirSync(home, { recursive: true })
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    KO_HOME: home,
    KO_STEPS: JSON.stringify({ profile: { plugin_paths: [PLUGINS], ...profile }, steps }),
    SDL_VIDEODRIVER: 'dummy',
    ...(process.env.KO_DEBUG ? { KO_DEBUG: '1' } : {})
  }
  return new Promise((resolve, reject) => {
    execFile(path.join(KOREADER_DIR!, 'luajit'), [DRIVER], { cwd: KOREADER_DIR, env, timeout: 120_000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      const line = stdout.split('\n').find((l) => l.startsWith('KO_RESULT '))
      const result = line ? (JSON.parse(line.slice('KO_RESULT '.length)) as KoResult) : null
      if (err || !result || result.error) {
        return reject(new Error(`KOReader failed: ${result?.error ?? err?.message ?? 'no result'}\nmessages: ${JSON.stringify(result?.messages ?? [])}\n--- stdout\n${stdout.slice(-6000)}\n--- stderr\n${stderr.slice(-6000)}`))
      }
      resolve(result)
    })
  })
}

const action = (r: KoResult, op: string, nth = 0) => r.steps[0].actions.filter((a: { op: string }) => a.op === op)[nth]

describe.skipIf(!KOREADER_DIR)('Round trips with KOReader and a Kobo', () => {
  const sequelize = createSequelize()
  const dir = mkdtempSync(path.join(tmpdir(), 'roundtrip-'))
  const libDir = path.join(dir, 'library')
  const homes = { a: path.join(dir, 'koreader-a'), b: path.join(dir, 'koreader-b'), c: path.join(dir, 'koreader-c') }
  const originals: Record<string, { path: string; holdingId: string; sha: string }> = {}
  let server: Server
  let base = ''
  let userId = ''
  let bearer = ''
  let sync = { server: '', username: '', password: '' }
  let opds = { opds12: '', opds2: '', basicAuth: '' }
  let kobo: KoboDevice
  const downloaded: Record<string, string> = {}
  const pushed: { percent?: number; progress?: string } = {}

  const api = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(`${base}${url}`, { method, headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    const text = await res.text()
    if (!res.ok) throw new Error(`${method} ${url} answered ${res.status}: ${text}`)
    return text ? JSON.parse(text) : null
  }

  beforeAll(async () => {
    initModels(sequelize)
    const app = createApp(sequelize)
    const umzug = migrator(sequelize)
    await umzug.down({ to: 0 })
    await umzug.up()
    resetSigningKeyCache()
    process.env.CACHE_DIR = path.join(dir, 'cache')
    // The store is never reached: the Kobo below has the store proxy off.
    process.env.KOBO_STORE_URL = 'http://127.0.0.1:9'
    delete process.env.PUBLIC_URL
    mkdirSync(libDir, { recursive: true })
    const user = await User.create({ username: 'reader', passwordHash: await hashPassword(PASSWORD), role: 'admin' })
    userId = user.get('id') as string
    bearer = await issueToken(userId)
    const libraryId = (await Library.create({ name: 'Books', type: 'books', folders: [libDir] })).get('id') as string
    for (const [i, title] of TITLES.entries()) {
      const p = path.join(libDir, `${title}.epub`)
      const bytes = longBook(title)
      writeFileSync(p, bytes)
      await addWork(sequelize, {
        title,
        contributors: [{ name: 'Ada Example', role: 'author' }],
        series: [{ name: 'Harbor Cycle', position: String(i + 1) }],
        editions: [{ format: 'ebook', publisher: 'Test Press', holdings: [{ kind: 'local', libraryId, files: [{ path: p }] }] }]
      })
      const f = await File.findOne({ where: { path: p } })
      originals[title] = { path: p, holdingId: f!.get('holdingId') as string, sha: sha(bytes) }
    }
    server = app.listen(0, '127.0.0.1')
    await new Promise<void>((resolve) => server.once('listening', () => resolve()))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

    sync = (await api('POST', '/api/v2/devices', { kind: 'kosync', name: 'KOReader' })).setup
    opds = (await api('POST', '/api/v2/devices', { kind: 'opds', name: 'KOReader catalogue' })).setup
    const koboSetup = (await api('POST', '/api/v2/devices', { kind: 'kobo', name: 'Kobo Libra', settings: { storeProxy: false } })).setup
    kobo = new KoboDevice(koboSetup.apiEndpoint)
  })

  afterAll(async () => {
    server?.close()
    await sequelize.close()
  })

  it('KOReader browses the catalogue over OPDS 1.2 with the account password and downloads every book', async () => {
    const dl = path.join(homes.a, 'books')
    mkdirSync(dl, { recursive: true })
    const r = await koreader(homes.a, [{ op: 'opds', url: opds.basicAuth, username: 'reader', password: PASSWORD, dir: dl, want: TITLES }])
    const step = r.steps[0]
    expect(step.titles).toEqual(expect.arrayContaining([...TITLES]))
    expect(step.downloads).toHaveLength(TITLES.length)
    for (const d of step.downloads) {
      expect(sha(readFileSync(d.path)), `${d.title} arrived intact`).toBe(originals[d.title].sha)
      downloaded[d.title] = d.path
    }
    const lantern = step.downloads.find((d: { title: string }) => d.title === 'Café Lantern')
    const response = await fetch(lantern.href, { headers: {
      Authorization: `Basic ${Buffer.from(`reader:${PASSWORD}`).toString('base64')}`,
      Range: 'bytes=0-15'
    } })
    expect(response.status).toBe(206)
    expect(response.headers.get('content-disposition')).toContain("filename*=UTF-8''Caf%C3%A9%20Lantern.epub")
    expect((await response.arrayBuffer()).byteLength).toBe(16)
    // KOReader reads only the legacy filename parameter; it gets the real name from it.
    expect(lantern.server_name).toBe('Café Lantern.epub')
  })

  it('a second KOReader uses an OPDS 2.0 device link, with no password', async () => {
    const dl = path.join(homes.b, 'books')
    mkdirSync(dl, { recursive: true })
    const r = await koreader(homes.b, [{ op: 'opds', url: opds.opds2, dir: dl, want: ['Quiet Harbor'] }])
    const [d] = r.steps[0].downloads
    expect(sha(readFileSync(d.path))).toBe(originals['Quiet Harbor'].sha)
    downloaded['b:Quiet Harbor'] = d.path
  })

  it('KOReader signs in to progress sync and its position reaches the library', async () => {
    expect(await hashAllFiles()).toBe(TITLES.length)
    const r = await koreader(homes.a, [
      {
        op: 'open',
        file: downloaded['Quiet Harbor'],
        actions: [
          { op: 'login', server: sync.server, username: sync.username, password: sync.password },
          { op: 'goto_percent', value: 40 },
          { op: 'push' },
          { op: 'report' }
        ]
      }
    ], { device_id: 'device-a' })
    expect(action(r, 'login').logged_in, r.messages.join(' | ')).toBe(true)
    const rep = action(r, 'report')
    expect(rep.pages).toBeGreaterThan(20)
    expect(rep.digest).toBe(await partialMd5(originals['Quiet Harbor'].path))
    expect(rep.percent).toBeGreaterThan(0.3)
    expect(rep.percent).toBeLessThan(0.5)
    expect(rep.progress).toMatch(/^\/body\/DocFragment\[\d+\]/)
    Object.assign(pushed, { percent: rep.percent, progress: rep.progress })

    const row = await KosyncProgress.findOne({ where: { document: rep.digest } })
    expect(row?.get('progress')).toBe(rep.progress)
    expect(row?.get('holdingId')).toBe(originals['Quiet Harbor'].holdingId)
    const latest = await latestProgress(userId, originals['Quiet Harbor'].holdingId)
    expect(latest?.get('fraction')).toBeCloseTo(rep.percent, 4)
    // Other readers get the place in the form they open, and it reads back as the very place KOReader sent.
    const locator = latest?.get('locator') as string
    expect(locator).toMatch(/^epubcfi\(\/6\/\d+!\/4\//)
    expect(firstIndexes(await placeForKoreader(originals['Quiet Harbor'].path, locator))).toBe(firstIndexes(rep.progress))
  })

  it('a second KOReader pulls that position and lands on the same spot', async () => {
    const r = await koreader(homes.b, [
      {
        op: 'open',
        file: downloaded['b:Quiet Harbor'],
        actions: [
          { op: 'login', server: sync.server, username: sync.username, password: sync.password },
          { op: 'report' },
          { op: 'pull' },
          { op: 'report' }
        ]
      }
    ], { device_id: 'device-b' })
    const before = action(r, 'report', 0)
    const after = action(r, 'report', 1)
    expect(before.percent).toBeLessThan(0.05)
    expect(after.progress, r.messages.join(' | ')).toBe(pushed.progress)
    expect(after.percent).toBeCloseTo(pushed.percent!, 2)
  })

  it('a Kobo syncs the library, with the KOReader position, and downloads KEPUBs and covers', async () => {
    const resources = await kobo.start()
    expect(resources.library_sync).toBe(`${kobo.apiEndpoint}/v1/library/sync`)
    const items = await kobo.sync()
    expect(items.filter((i) => i.NewEntitlement)).toHaveLength(TITLES.length)
    expect(kobo.syncToken).toBeTruthy()
    const harbor = kobo.byTitle('Quiet Harbor')
    expect(harbor.readingState?.StatusInfo.Status).toBe('Reading')
    expect(harbor.readingState?.CurrentBookmark.ProgressPercent).toBeCloseTo(pushed.percent! * 100, 0)

    for (const title of TITLES) {
      const book = kobo.byTitle(title)
      const file = await kobo.download(book)
      expect(file.format).toBe('KEPUB')
      expect(file.contentType).toMatch(/epub/)
      const zip = unzipSync(file.bytes)
      expect(strFromU8(zip.mimetype)).toBe('application/epub+zip')
      const chapter = strFromU8(zip['OEBPS/text/c3.xhtml'])
      expect(chapter).toMatch(/class="koboSpan" id="kobo\.\d+\.\d+"/)
      const kepub = path.join(dir, `${title}.kepub.epub`)
      writeFileSync(kepub, file.bytes)
      downloaded[`kobo:${title}`] = kepub
      const cover = await kobo.cover(book)
      expect(cover.status).toBe(200)
      expect(cover.type).toMatch(/^image\//)
      expect(cover.bytes.length).toBeGreaterThan(0)
    }
    // A second sync right away has nothing new.
    expect(await kobo.sync()).toEqual([])
  })

  it('KOReader opens the KEPUB the Kobo got', async () => {
    const r = await koreader(homes.c, [{ op: 'open', file: downloaded['kobo:Café Lantern'], actions: [{ op: 'goto_percent', value: 50 }, { op: 'report' }] }], { device_id: 'device-c' })
    const rep = action(r, 'report')
    expect(rep.pages).toBeGreaterThan(20)
    expect(rep.title).toBe('Café Lantern')
    expect(rep.percent).toBeGreaterThan(0.4)
  })

  it('reading on the Kobo moves KOReader along through the Biblionox plugin', async () => {
    const harbor = kobo.byTitle('Quiet Harbor')
    const saved = await kobo.putState(harbor, 75, { Value: 'kobo.9.12', Source: 'OEBPS/text/c8.xhtml' })
    expect(saved.RequestResult).toBe('Success')
    const r = await koreader(homes.a, [
      {
        op: 'open',
        file: downloaded['Quiet Harbor'],
        actions: [{ op: 'biblionox', server: base, username: sync.username, password: sync.password }, { op: 'biblionox_pull' }, { op: 'report' }]
      }
    ], { device_id: 'device-a' })
    expect(action(r, 'biblionox').configured).toBe(true)
    const rep = action(r, 'report')
    expect(rep.percent, r.messages.join(' | ')).toBeGreaterThan(0.72)
    expect(rep.percent).toBeLessThan(0.78)
    expect(r.messages.some((m) => m.includes('Kobo Libra')), r.messages.join(' | ')).toBe(true)
  })

  it('finishing a book in KOReader marks it finished on the Kobo', async () => {
    const r = await koreader(homes.a, [
      { op: 'open', file: downloaded['Quiet Harbor'], actions: [{ op: 'biblionox_status', status: 'finished' }] }
    ], { device_id: 'device-a' })
    expect(r.messages.join(' | ')).toMatch(/Marked as read/)
    const latest = await latestProgress(userId, originals['Quiet Harbor'].holdingId)
    expect(latest?.get('finished')).toBe(true)
    const items = await kobo.sync()
    const state = items.map((i) => (i.ChangedReadingState as { ReadingState: { EntitlementId: string; StatusInfo: { Status: string } } } | undefined)?.ReadingState).find((s) => s?.EntitlementId === originals['Quiet Harbor'].holdingId)
    expect(state?.StatusInfo.Status).toBe('Finished')
    expect(kobo.byTitle('Quiet Harbor').readingState?.StatusInfo.Status).toBe('Finished')
  })

  it('progress from the web app reaches both the Kobo and KOReader', async () => {
    await api('POST', '/api/v2/progress', { holdingId: originals['Salt Road'].holdingId, fraction: 0.6, device: 'web' })
    const items = await kobo.sync()
    const state = kobo.byTitle('Salt Road').readingState
    expect(items.length).toBeGreaterThan(0)
    expect(state?.CurrentBookmark.ProgressPercent).toBe(60)
    expect(state?.CurrentBookmark.Location).toBeUndefined()

    const r = await koreader(homes.a, [
      { op: 'open', file: downloaded['Salt Road'], actions: [{ op: 'biblionox_pull' }, { op: 'report' }] }
    ], { device_id: 'device-a' })
    const rep = action(r, 'report')
    expect(rep.percent, r.messages.join(' | ')).toBeGreaterThan(0.57)
    expect(rep.percent).toBeLessThan(0.63)
  })

  it('a place saved in the web reader opens at the same paragraph in KOReader', async () => {
    // Chapter 8, paragraph 20, ten characters in. The percentage is wrong on purpose: only the exact place can land there.
    await new Promise((r) => setTimeout(r, 1100))
    await api('POST', '/api/v2/progress', { holdingId: originals['Salt Road'].holdingId, fraction: 0.2, locator: 'epubcfi(/6/16!/4/42,/1:10,/1:60)', device: 'web' })
    const there = (rep: { progress: string; percent: number }, messages: string[]) => {
      // KOReader reports the top of the page it shows, which is at or a little before the place it was sent to.
      expect(rep.progress, messages.join(' | ')).toMatch(/^\/body\/DocFragment\[8\]\//)
      expect(rep.percent).toBeGreaterThan(0.56)
      expect(rep.percent).toBeLessThan(0.635)
    }
    const bySync = await koreader(homes.a, [
      {
        op: 'open',
        file: downloaded['Salt Road'],
        actions: [{ op: 'login', server: sync.server, username: sync.username, password: sync.password }, { op: 'goto_percent', value: 5 }, { op: 'pull' }, { op: 'report' }]
      }
    ], { device_id: 'device-a' })
    there(action(bySync, 'report'), bySync.messages)
    const byPlugin = await koreader(homes.c, [
      {
        op: 'open',
        file: downloaded['Salt Road'],
        actions: [{ op: 'biblionox', server: base, username: sync.username, password: sync.password }, { op: 'goto_percent', value: 5 }, { op: 'biblionox_pull' }, { op: 'report' }]
      }
    ], { device_id: 'device-c' })
    there(action(byPlugin, 'report'), byPlugin.messages)
    // The Kobo takes the new place as well, so the next test starts with nothing waiting for it.
    await kobo.sync()
  })

  it('a book removed on the Kobo stays off it', async () => {
    const lantern = kobo.byTitle('Café Lantern')
    await kobo.remove(lantern)
    expect(await kobo.sync()).toEqual([])
    expect(() => kobo.byTitle('Café Lantern')).toThrow()
    // A Kobo that was reset starts again from nothing and gets the rest of the library.
    const fresh = new KoboDevice(kobo.apiEndpoint)
    await fresh.start()
    await fresh.sync()
    expect([...fresh.library.values()].map((b) => b.title).sort()).toEqual(['Quiet Harbor', 'Salt Road'])
  })
})

/**
 * The Kobo half on its own, so it runs everywhere (no KOReader needed): a Kobo stand-in, the
 * KOReader sync protocol spoken over HTTP, and the web app, all against one loopback server.
 */
describe('Kobo round trips over HTTP', () => {
  const sequelize = createSequelize()
  const dir = mkdtempSync(path.join(tmpdir(), 'kobo-roundtrip-'))
  const books: Record<string, { path: string; holdingId: string }> = {}
  let server: Server
  let base = ''
  let bearer = ''
  let userId = ''
  let kobo: KoboDevice
  let syncAuth = { 'x-auth-user': '', 'x-auth-key': '' }

  const call = async (method: string, url: string, body?: unknown, headers: Record<string, string> = { Authorization: `Bearer ${bearer}` }) => {
    const res = await fetch(`${base}${url}`, { method, headers: { ...headers, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    const text = await res.text()
    if (!res.ok) throw new Error(`${method} ${url} answered ${res.status}: ${text}`)
    return text ? JSON.parse(text) : null
  }

  beforeAll(async () => {
    initModels(sequelize)
    const app = createApp(sequelize)
    const umzug = migrator(sequelize)
    await umzug.down({ to: 0 })
    await umzug.up()
    resetSigningKeyCache()
    process.env.CACHE_DIR = path.join(dir, 'cache')
    process.env.KOBO_STORE_URL = 'http://127.0.0.1:9'
    delete process.env.PUBLIC_URL
    const user = await User.create({ username: 'reader', passwordHash: await hashPassword(PASSWORD), role: 'admin' })
    userId = user.get('id') as string
    bearer = await issueToken(userId)
    const libraryId = (await Library.create({ name: 'Books', type: 'books', folders: [dir] })).get('id') as string
    for (const title of TITLES) {
      const p = path.join(dir, `${title}.epub`)
      writeFileSync(p, longBook(title))
      await addWork(sequelize, { title, contributors: [{ name: 'Ada Example', role: 'author' }], editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId, files: [{ path: p }] }] }] })
      const f = await File.findOne({ where: { path: p } })
      books[title] = { path: p, holdingId: f!.get('holdingId') as string }
    }
    await hashAllFiles()
    server = app.listen(0, '127.0.0.1')
    await new Promise<void>((resolve) => server.once('listening', () => resolve()))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const sync = (await call('POST', '/api/v2/devices', { kind: 'kosync', name: 'KOReader' })).setup
    syncAuth = { 'x-auth-user': sync.username, 'x-auth-key': createHash('md5').update(sync.password).digest('hex') }
    kobo = new KoboDevice((await call('POST', '/api/v2/devices', { kind: 'kobo', name: 'Kobo Libra', settings: { storeProxy: false } })).setup.apiEndpoint)
  })

  afterAll(async () => {
    server?.close()
    await sequelize.close()
  })

  it('syncs the library, downloads KEPUBs and covers, then has nothing new', async () => {
    await kobo.start()
    const items = await kobo.sync()
    expect(items.filter((i) => i.NewEntitlement)).toHaveLength(TITLES.length)
    for (const title of TITLES) {
      const book = kobo.byTitle(title)
      const file = await kobo.download(book)
      expect(file.format).toBe('KEPUB')
      const zip = unzipSync(file.bytes)
      expect(strFromU8(zip.mimetype)).toBe('application/epub+zip')
      expect(strFromU8(zip['OEBPS/text/c3.xhtml'])).toMatch(/class="koboSpan" id="kobo\.\d+\.\d+"/)
      const cover = await kobo.cover(book)
      expect(cover.status).toBe(200)
      expect(cover.type).toMatch(/^image\//)
    }
    expect(await kobo.sync()).toEqual([])
  })

  it('a KOReader position reaches the Kobo, and the Kobo position reaches KOReader readers', async () => {
    const document = await partialMd5(books['Quiet Harbor'].path)
    await call('PUT', '/kosync/syncs/progress', { document, progress: '/body/DocFragment[5]/body/p[3]/text().0', percentage: 0.4, device: 'Clara', device_id: 'a' }, syncAuth)
    await kobo.sync()
    const state = kobo.byTitle('Quiet Harbor').readingState
    expect(state?.StatusInfo.Status).toBe('Reading')
    expect(state?.CurrentBookmark.ProgressPercent).toBe(40)

    await kobo.putState(kobo.byTitle('Quiet Harbor'), 75, { Value: 'kobo.9.12', Source: 'OEBPS/text/c8.xhtml' })
    const plugin = await call('GET', `/api/v2/koreader/books/${document}`, undefined, syncAuth)
    expect(plugin.progress.fraction).toBe(0.75)
    expect(plugin.progress.device).toBe('Kobo Libra')
    // The Kobo may get its own state back; it must be exactly what it sent.
    const echoed = (await kobo.sync()).map((i) => (i.ChangedReadingState as { ReadingState: KoboState } | undefined)?.ReadingState).filter(Boolean)
    for (const s of echoed) expect(s?.CurrentBookmark).toMatchObject({ ProgressPercent: 75, Location: { Value: 'kobo.9.12' } })
    expect(kobo.byTitle('Quiet Harbor').readingState?.StatusInfo.TimesStartedReading).toBe(1)
  })

  it('marking a book read in KOReader finishes it on the Kobo', async () => {
    const document = await partialMd5(books['Quiet Harbor'].path)
    await call('PUT', `/api/v2/koreader/books/${document}/status`, { status: 'finished', device: 'KOReader' }, syncAuth)
    expect((await latestProgress(userId, books['Quiet Harbor'].holdingId))?.get('finished')).toBe(true)
    await kobo.sync()
    expect(kobo.byTitle('Quiet Harbor').readingState?.StatusInfo.Status).toBe('Finished')
  })

  it('web progress reaches the Kobo without a stale Kobo location', async () => {
    await call('POST', '/api/v2/progress', { holdingId: books['Salt Road'].holdingId, fraction: 0.6, device: 'web' })
    await kobo.sync()
    const state = kobo.byTitle('Salt Road').readingState
    expect(state?.CurrentBookmark.ProgressPercent).toBe(60)
    expect(state?.CurrentBookmark.Location).toBeUndefined()
  })

  it('a second Kobo gets the positions of the first', async () => {
    const other = new KoboDevice((await call('POST', '/api/v2/devices', { kind: 'kobo', name: 'Kobo Clara', settings: { storeProxy: false } })).setup.apiEndpoint)
    await other.start()
    await other.sync()
    expect(other.byTitle('Quiet Harbor').readingState?.StatusInfo.Status).toBe('Finished')
    expect(other.byTitle('Salt Road').readingState?.CurrentBookmark.ProgressPercent).toBe(60)
    await other.putState(other.byTitle('Café Lantern'), 33, { Value: 'kobo.4.2', Source: 'OEBPS/text/c3.xhtml' })
    await kobo.sync()
    const state = kobo.byTitle('Café Lantern').readingState
    expect(state?.CurrentBookmark.ProgressPercent).toBe(33)
    expect(state?.CurrentBookmark.Location?.Value).toBe('kobo.4.2')
  })

  it('a book removed on the Kobo stays off it, even after a reset', async () => {
    await kobo.remove(kobo.byTitle('Café Lantern'))
    expect(await kobo.sync()).toEqual([])
    const reset = new KoboDevice(kobo.apiEndpoint)
    await reset.start()
    await reset.sync()
    expect([...reset.library.values()].map((b) => b.title).sort()).toEqual(['Quiet Harbor', 'Salt Road'])
  })
})
