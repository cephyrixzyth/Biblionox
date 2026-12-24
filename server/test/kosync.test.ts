import { execFile } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { hashPassword, issueToken, resetSigningKeyCache } from '../src/auth/index.js'
import { createSequelize } from '../src/db/index.js'
import { migrator } from '../src/db/migrate.js'
import { addWork } from '../src/library/catalog.js'
import { latestProgress } from '../src/library/progress.js'
import { JobQueue } from '../src/jobs/queue.js'
import { File, initModels, Job, KosyncProgress, Library, User } from '../src/model/index.js'
import { md5 } from '../src/sync/devices.js'
import { hashAllFiles, partialMd5 } from '../src/sync/document-hash.js'
import { defineDeviceJobs, HASH_FILES_JOB } from '../src/sync/jobs.js'
import { makeEpub } from './helpers/epub.js'

const sequelize = createSequelize()
initModels(sequelize)
const queue = new JobQueue()
defineDeviceJobs(queue)
const app = createApp(sequelize, { queue })
const dir = mkdtempSync(path.join(tmpdir(), 'kosync-'))
let auth = { 'x-auth-user': 'reader', 'x-auth-key': '' }
let readerId = ''
let holdingId = ''
let bookPath = ''

/** P(n) from the kosync spec's synthetic vectors: byte i is (i * 31 + (i >> 8)) mod 256. */
function synthetic(n: number) {
  const b = Buffer.alloc(n)
  for (let i = 0; i < n; i++) b[i] = (i * 31 + (i >> 8)) & 0xff
  const p = path.join(dir, `p${n}.bin`)
  writeFileSync(p, b)
  return p
}

beforeAll(async () => {
  const umzug = migrator(sequelize)
  await umzug.down({ to: 0 })
  await umzug.up()
  resetSigningKeyCache()
  const user = await User.create({ username: 'reader', passwordHash: await hashPassword('reader password'), role: 'user' })
  readerId = user.get('id') as string
  await User.create({ username: 'other', passwordHash: await hashPassword('other password'), role: 'user' })
  bookPath = path.join(dir, 'Harbor Signal.epub')
  writeFileSync(bookPath, makeEpub('Harbor Signal'))
  const lib = await Library.create({ name: 'Books', type: 'books', folders: [dir] })
  const work = await addWork(sequelize, {
    title: 'Harbor Signal',
    contributors: [{ name: 'Ada Example', role: 'author' }],
    editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId: lib.get('id') as string, files: [{ path: bookPath }] }] }]
  })
  const file = await File.findOne({ where: { path: bookPath } })
  holdingId = file!.get('holdingId') as string
  expect(work.get('id')).toBeTruthy()
})
afterAll(() => sequelize.close())

async function linkKoreader(username: string, userId: string) {
  const token = await issueToken(userId)
  const res = await request(app).post('/api/v2/devices').set('Authorization', `Bearer ${token}`).send({ kind: 'kosync', name: 'KOReader' })
  expect(res.status).toBe(201)
  expect(res.body.setup).toMatchObject({ username })
  expect(res.body.setup.server).toMatch(/\/kosync$/)
  return res.body.setup.password as string
}

describe('KOReader document ids', () => {
  it('match the published test vectors', async () => {
    const vectors: [number, string][] = [
      [500, '21f0df72cce9bc7da8dae2512ee5feed'],
      [1024, 'f4cd1641040a17288bb6104d9e66bdb5'],
      [1025, '170a888db01c00d8fc3e5d8d84de5838'],
      [2048, 'd0e59a0c7b893c3b8d6a9bddbd64e631'],
      [3000, 'd0e59a0c7b893c3b8d6a9bddbd64e631'],
      [200000, '1784b150454ef4cf6780ceb94af0386f'],
      [1050000, '0fca5c751677ecbc2dcfe80ea75ace32']
    ]
    for (const [n, digest] of vectors) expect(await partialMd5(synthetic(n)), `P(${n})`).toBe(digest)
  })
})

describe('KOReader sync', () => {
  it('signs in with the generated sync password and refuses anything else', async () => {
    const password = await linkKoreader('reader', readerId)
    expect(password).toMatch(/^[a-z2-9]{5}(-[a-z2-9]{5}){3}$/)
    auth = { 'x-auth-user': 'reader', 'x-auth-key': md5(password) }
    const ok = await request(app).get('/kosync/users/auth').set(auth).set('Accept', 'application/vnd.koreader.v1+json')
    expect(ok.status).toBe(200)
    expect(ok.body).toEqual({ authorized: 'OK' })
    const bad = await request(app).get('/kosync/users/auth').set({ ...auth, 'x-auth-key': md5('guess') })
    expect(bad.status).toBe(401)
    expect(bad.body).toEqual({ message: 'Unauthorized', code: 2001 })
    // The account password is not the sync password.
    expect((await request(app).get('/kosync/users/auth').set({ ...auth, 'x-auth-key': md5('reader password') })).status).toBe(401)
  })

  it('has registration switched off', async () => {
    const res = await request(app).post('/kosync/users/create').send({ username: 'new', password: md5('x') })
    expect(res.status).toBe(402)
    expect(res.body.code).toBe(2005)
  })

  it('stores positions, reads them back exactly, and returns {} for unknown documents', async () => {
    const progress = '/body/DocFragment[11]/body/div/p[7]/text().123'
    const put = await request(app).put('/kosync/syncs/progress').set(auth).send({ document: 'abc123', progress, percentage: 0.42, device: 'Clara', device_id: 'DEV1' })
    expect(put.status).toBe(200)
    expect(Object.keys(put.body).sort()).toEqual(['document', 'timestamp'])
    expect(Number.isInteger(put.body.timestamp)).toBe(true)
    const get = await request(app).get('/kosync/syncs/progress/abc123').set(auth)
    expect(get.body).toMatchObject({ document: 'abc123', progress, percentage: 0.42, device: 'Clara', device_id: 'DEV1' })
    expect((await request(app).get('/kosync/syncs/progress/never-seen').set(auth)).body).toEqual({})
  })

  it('validates fields the way KOReader expects', async () => {
    const put = (body: unknown) => request(app).put('/kosync/syncs/progress').set(auth).set('Content-Type', 'application/json').send(JSON.stringify(body))
    expect((await put({ progress: '1', percentage: 0.1, device: 'x' })).body.code).toBe(2004)
    expect((await put({ document: 'a:b', progress: '1', percentage: 0.1, device: 'x' })).body.code).toBe(2004)
    expect((await put({ document: 'a', percentage: 0.1, device: 'x' })).body.code).toBe(2003)
    expect((await put({ document: 'a', progress: '1', percentage: 'many', device: 'x' })).body.code).toBe(2003)
    expect((await put({ document: 'a', progress: '1', percentage: 0, device: 'x' })).status).toBe(200)
    expect((await request(app).put('/kosync/syncs/progress').set(auth).set('Content-Type', 'application/json').send('[1]')).body.code).toBe(104)
    expect((await request(app).put('/kosync/syncs/progress').set(auth).set('Content-Type', 'application/json').send('{oops')).body.code).toBe(103)
  })

  it('keeps each account to its own positions', async () => {
    const other = await User.findOne({ where: { username: 'other' } })
    const password = await linkKoreader('other', other!.get('id') as string)
    const res = await request(app).get('/kosync/syncs/progress/abc123').set({ 'x-auth-user': 'other', 'x-auth-key': md5(password) })
    expect(res.body).toEqual({})
  })

  it('matches KOReader positions to books in the library and shares them with other readers', async () => {
    expect(await hashAllFiles()).toBe(1)
    const document = await partialMd5(bookPath)
    await request(app).put('/kosync/syncs/progress').set(auth).send({ document, progress: '/body/DocFragment[2].0', percentage: 0.25, device: 'Clara' }).expect(200)
    const latest = await latestProgress(readerId, holdingId)
    expect(latest?.get('fraction')).toBe(0.25)
    expect(JSON.parse(latest?.get('locator') as string)).toEqual({ type: 'koreader', progress: '/body/DocFragment[2].0' })
    // The file-name method works too.
    const byName = md5('Harbor Signal.epub')
    await request(app).put('/kosync/syncs/progress').set(auth).send({ document: byName, progress: '3', percentage: 0.5, device: 'Clara' }).expect(200)
    expect((await latestProgress(readerId, holdingId))?.get('fraction')).toBe(0.5)
  })

  it('lands on the same line when moving between KOReader and the web reader', async () => {
    const document = await partialMd5(bookPath)
    const web = { Authorization: `Bearer ${await issueToken(readerId)}` }
    const pull = async () => (await request(app).get(`/kosync/syncs/progress/${document}`).set(auth).expect(200)).body
    // KOReader saves a place in the paragraph; other readers get it in the form they open.
    await request(app).put('/kosync/syncs/progress').set(auth).send({ document, progress: '/body/DocFragment/body/p/text().5', percentage: 0.3, device: 'Clara', device_id: 'CLARA1' }).expect(200)
    expect((await latestProgress(readerId, holdingId))?.get('locator')).toBe('epubcfi(/6/2!/4/4/1:5)')
    // KOReader itself still gets back exactly what it sent.
    expect(await pull()).toMatchObject({ progress: '/body/DocFragment/body/p/text().5', percentage: 0.3, device: 'Clara', device_id: 'CLARA1' })
    // Reading on in the web app: KOReader is offered that place, as its own kind of position.
    await new Promise((r) => setTimeout(r, 1100))
    await request(app).post('/api/v2/progress').set(web).send({ holdingId, fraction: 0.6, locator: 'epubcfi(/6/2[c0]!/4/4,/1:24,/1:40)', device: 'Web' }).expect(201)
    const offered = await pull()
    expect(offered).toMatchObject({ document, progress: '/body/DocFragment/body/p/text().24', percentage: 0.6, device: 'Web', device_id: 'biblionox' })
    expect(offered.timestamp).toBeGreaterThan(0)
    // The add-on's "go to my place" gets the same exact place.
    const book = await request(app).get(`/api/v2/koreader/books/${document}`).set(auth).expect(200)
    expect(book.body.progress).toMatchObject({ fraction: 0.6, place: '/body/DocFragment/body/p/text().24' })
    // Once KOReader saves again, it is the newest and gets its own place back.
    await request(app).put('/kosync/syncs/progress').set(auth).send({ document, progress: '/body/DocFragment/body/p/text().30', percentage: 0.7, device: 'Clara', device_id: 'CLARA1' }).expect(200)
    expect(await pull()).toMatchObject({ progress: '/body/DocFragment/body/p/text().30', device_id: 'CLARA1' })
    // A place the web reader saved that can't be matched (only a percentage) leaves KOReader with its own.
    await new Promise((r) => setTimeout(r, 1100))
    await request(app).post('/api/v2/progress').set(web).send({ holdingId, fraction: 0.8, device: 'Web' }).expect(201)
    expect(await pull()).toMatchObject({ progress: '/body/DocFragment/body/p/text().30', device_id: 'CLARA1' })
  })

  it('finds the book for a position that came first, with nobody asking for it', async () => {
    await queue.drain()
    const late = path.join(dir, 'Late Arrival.epub')
    writeFileSync(late, makeEpub('Late Arrival'))
    await addWork(sequelize, { title: 'Late Arrival', editions: [{ format: 'ebook', holdings: [{ kind: 'local', files: [{ path: late }] }] }] })
    const holding = (await File.findOne({ where: { path: late } }))!.get('holdingId') as string
    const runs = () => Job.count({ where: { type: HASH_FILES_JOB } })
    const before = await runs()
    const push = (document: string, percentage: number) => request(app).put('/kosync/syncs/progress').set(auth).send({ document, progress: '/body/DocFragment[3].0', percentage, device: 'Clara' }).expect(200)
    const document = await partialMd5(late)
    await push(document, 0.4)
    expect(await latestProgress(readerId, holding)).toBeNull()
    const sent = Number((await KosyncProgress.findOne({ where: { document } }))!.get('timestamp'))
    await queue.drain()
    const found = await latestProgress(readerId, holding)
    expect(found?.get('fraction')).toBe(0.4)
    expect(new Date(found!.get('at') as Date).getTime()).toBe(sent * 1000)
    expect(await runs()).toBe(before + 1)
    // From now on it is known straight away.
    await push(document, 0.5)
    expect((await latestProgress(readerId, holding))?.get('fraction')).toBe(0.5)
    // A document that isn't in the library doesn't start a run with every page.
    await push('f'.repeat(32), 0.1)
    await queue.drain()
    for (const p of [0.2, 0.3]) await push('f'.repeat(32), p)
    expect(await runs()).toBe(before + 2)
  })

  it('refuses a disabled account', async () => {
    const other = (await User.findOne({ where: { username: 'other' } }))!
    const headers = { 'x-auth-user': 'other', 'x-auth-key': md5(await linkKoreader('other', other.get('id') as string)) }
    expect((await request(app).get('/kosync/users/auth').set(headers)).status).toBe(200)
    await other.update({ disabled: true })
    expect((await request(app).get('/kosync/users/auth').set(headers)).status).toBe(401)
    await other.update({ disabled: false })
  })

  it('passes the kosync conformance verifier', async () => {
    const server = app.listen(0)
    try {
      const { port } = server.address() as AddressInfo
      const verifier = path.join(path.dirname(fileURLToPath(import.meta.url)), 'vendor', 'kosync-verify.mjs')
      const other = await linkKoreader('other', (await User.findOne({ where: { username: 'other' } }))!.get('id') as string)
      const { stdout } = await promisify(execFile)(
        process.execPath,
        [verifier, '--base-url', `http://127.0.0.1:${port}/kosync`, '--user', 'reader', '--key', auth['x-auth-key'], '--second-user', 'other', '--second-key', md5(other), '--registration-off', '--quiet', '--json', path.join(dir, 'report.json')],
        { timeout: 60_000 }
      ).catch((err: { stdout?: string; stderr?: string }) => {
        throw new Error(`verifier failed:\n${err.stdout ?? ''}\n${err.stderr ?? ''}`)
      })
      const report = JSON.parse((await import('node:fs')).readFileSync(path.join(dir, 'report.json'), 'utf8'))
      expect(report.conformant, stdout).toBe(true)
    } finally {
      server.close()
    }
  })
})
