import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { wav } from '../../web/e2e/fixtures.mjs'
import { createApp } from '../src/app.js'
import { createSequelize } from '../src/db/index.js'
import { migrator } from '../src/db/migrate.js'
import { Edition, File, initModels, Library, ProgressEvent, UserLibraryGrant, Work, WorkSeries } from '../src/model/index.js'

const db = createSequelize()
const mediaRoot = mkdtempSync(path.join(tmpdir(), 'abs-migration-'))
const prefix = '/api/v2/admin/import/audiobookshelf'
initModels(db)
const app = createApp(db)
let admin: string
let reader: { id: string; token: string }
let second: { id: string; token: string }
let restricted: { id: string; token: string }
let libraryId: string

async function makeReader(username: string) {
  const created = await request(app).post('/api/v2/admin/users').set('Authorization', admin).send({ username, password: 'fixture-password' }).expect(201)
  const signed = await request(app).post('/api/v2/login').send({ username, password: 'fixture-password' }).expect(200)
  return { id: created.body.id as string, token: `Bearer ${signed.body.token}` }
}

beforeAll(async () => {
  const umzug = migrator(db)
  await umzug.down({ to: 0 })
  await umzug.up()
  const setup = await request(app).post('/api/v2/setup').send({ username: 'owner', password: 'fixture-password' }).expect(201)
  admin = `Bearer ${setup.body.token}`
  reader = await makeReader('reader')
  second = await makeReader('second')
  restricted = await makeReader('restricted')
  await request(app).patch(`/api/v2/admin/users/${restricted.id}`).set('Authorization', admin).send({ access: { allLibraries: false, libraryIds: [] } }).expect(200)
  const library = await Library.create({ name: 'Restored audiobooks', type: 'audiobooks', folders: [mediaRoot] })
  libraryId = library.get('id') as string
  for (const filename of ['first.wav', 'second.wav', 'changed.wav']) writeFileSync(path.join(mediaRoot, filename), wav(10))
})

afterAll(async () => {
  await db.close()
  rmSync(mediaRoot, { recursive: true, force: true })
})

function snapshot() {
  return {
    snapshot: {
      version: 1,
      instance: 'test-abs',
      sourceVersion: '2.35.1',
      items: [{
        id: 'book-1',
        libraryId: 'abs-library',
        mediaType: 'book',
        media: {
          duration: 20,
          metadata: { title: 'The Test Recording', authors: [{ name: 'Author One' }], narrators: ['Narrator One'], series: [{ name: 'Fixture series', sequence: '2' }] },
          chapters: [{ start: 0, end: 15, title: 'Across two tracks' }, { start: 15, end: 20, title: 'Finale' }],
          audioFiles: [
            { index: 2, duration: 10, metadata: { path: '/source/second.wav' } },
            { index: 1, duration: 10, metadata: { path: '/source/first.wav' } }
          ]
        }
      }],
      users: [2, 8, 4].map((currentTime, index) => ({
        id: `person-${index}`,
        mediaProgress: [{ libraryItemId: 'book-1', currentTime, progress: currentTime / 20, lastUpdate: 1700000000000 }]
      }))
    },
    libraries: [{ sourceLibraryId: 'abs-library', sourceRoot: '/source', targetLibraryId: libraryId, targetRoot: mediaRoot }],
    accounts: { 'person-0': reader.id, 'person-1': second.id, 'person-2': restricted.id }
  }
}

describe('Audiobookshelf Migration', () => {
  it('protects preview and write routes from non-admin accounts', async () => {
    await request(app).post(`${prefix}/preview`).send(snapshot()).expect(401)
    await request(app).post(`${prefix}/apply`).set('Authorization', reader.token).send(snapshot()).expect(403)
  })

  it('previews without writing, preserves track order and separate progress, and skips safe replays', async () => {
    const body = snapshot()
    const preview = await request(app).post(`${prefix}/preview`).set('Authorization', admin).send(body).expect(200)
    expect(preview.body.items).toMatchObject([{ id: 'book-1', status: 'ready', tracks: 2, chapters: 3, mappedAccounts: 2 }])
    expect(preview.body.items[0].notes).toContain('Progress omitted for account person-2 without access to this work')
    expect(await Work.count()).toBe(0)
    const selection = { ...body, previewVersion: preview.body.version, itemIds: ['book-1'] }
    const commit = await request(app).post(`${prefix}/apply`).set('Authorization', admin).send(selection).expect(200)
    expect(commit.body).toEqual({ books: 1, progress: 2 })
    const files = await File.findAll({ order: [['trackIndex', 'ASC']] })
    expect(files.map((file) => path.basename(file.get('path') as string))).toEqual(['first.wav', 'second.wav'])
    expect(files[1].get('chapters')).toEqual([{ start: 0, end: 5, title: 'Across two tracks' }, { start: 5, end: 10, title: 'Finale' }])
    expect(await WorkSeries.count()).toBe(1)
    expect(await Edition.count()).toBe(1)
    const events = await ProgressEvent.findAll({ order: [['positionSec', 'ASC']] })
    expect(events.map((row) => [row.get('userId'), row.get('positionSec')])).toEqual([[reader.id, 2], [second.id, 8]])
    expect(await UserLibraryGrant.count()).toBe(0)
    expect(readFileSync(path.join(mediaRoot, 'first.wav'))).toEqual(wav(10))
    const fileId = files[0].get('id')
    const restartedApp = createApp(db)
    await request(restartedApp).get(`/api/v2/files/${fileId}`).set('Authorization', reader.token).set('Range', 'bytes=0-15').expect(206)
    await request(restartedApp).get(`/api/v2/files/${fileId}`).set('Authorization', restricted.token).expect(404)
    await request(app).post(`${prefix}/apply`).set('Authorization', admin).send(selection).expect(400)
    const repeat = await request(app).post(`${prefix}/preview`).set('Authorization', admin).send(body).expect(200)
    expect(repeat.body.items[0].status).toBe('already-imported')
    const skipped = await request(app).post(`${prefix}/apply`).set('Authorization', admin).send({ ...selection, previewVersion: repeat.body.version }).expect(200)
    expect(skipped.body).toEqual({ books: 0, progress: 0 })
    expect(await Work.count()).toBe(1)
    expect(await ProgressEvent.count()).toBe(2)
  })

  it('rejects traversal, marks already catalogued files and refuses stale preview', async () => {
    const body = snapshot()
    body.snapshot.instance = 'another-abs'
    const book = body.snapshot.items[0]
    book.media.chapters = []
    book.media.audioFiles = [{ index: 1, duration: 10, metadata: { path: '/source/../changed.wav' } }]
    const traversal = await request(app).post(`${prefix}/preview`).set('Authorization', admin).send(body).expect(200)
    expect(traversal.body.items[0].status).toBe('unavailable-file')
    book.media.audioFiles[0].metadata.path = '/source/first.wav'
    const duplicate = await request(app).post(`${prefix}/preview`).set('Authorization', admin).send(body).expect(200)
    expect(duplicate.body.items[0].status).toBe('file-conflict')
    book.media.audioFiles[0].metadata.path = '/source/changed.wav'
    const before = await request(app).post(`${prefix}/preview`).set('Authorization', admin).send(body).expect(200)
    expect(before.body.items[0].status).toBe('ready')
    const invalidBatch = { ...body, previewVersion: before.body.version, itemIds: ['book-1', 'missing-item'] }
    await request(app).post(`${prefix}/apply`).set('Authorization', admin).send(invalidBatch).expect(400)
    expect(await Work.count()).toBe(1)
    expect(await ProgressEvent.count()).toBe(2)
    writeFileSync(path.join(mediaRoot, 'changed.wav'), wav(12))
    const stale = await request(app).post(`${prefix}/apply`).set('Authorization', admin).send({ ...body, previewVersion: before.body.version, itemIds: ['book-1'] }).expect(400)
    expect(stale.body.error).toMatch(/Preview it again/)
    expect(await Work.count()).toBe(1)
  })
})
