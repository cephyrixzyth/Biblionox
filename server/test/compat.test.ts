import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { hashPassword, resetSigningKeyCache } from '../src/auth/index.js'
import { createSequelize } from '../src/db/index.js'
import { migrator } from '../src/db/migrate.js'
import { addWork } from '../src/library/catalog.js'
import { initModels, Library, User } from '../src/model/index.js'

const sequelize = createSequelize()
initModels(sequelize)
const app = createApp(sequelize)
const dir = mkdtempSync(path.join(tmpdir(), 'media-'))
let token = ''
let itemId = ''
let libraryId = ''

beforeAll(async () => {
  const umzug = migrator(sequelize)
  await umzug.down({ to: 0 })
  await umzug.up()
  resetSigningKeyCache()
  writeFileSync(path.join(dir, '01.mp3'), Buffer.alloc(2048, 1))
  writeFileSync(path.join(dir, '02.mp3'), Buffer.alloc(2048, 2))
  const lib = await Library.create({ name: 'Audiobooks', type: 'audiobooks', folders: [dir] })
  libraryId = lib.get('id') as string
  await addWork(sequelize, {
    title: 'Harbor Signal',
    contributors: [{ name: 'Ada Example', role: 'author' }],
    editions: [
      {
        format: 'audiobook',
        contributors: [{ name: 'Sam Reader', role: 'narrator' }],
        holdings: [
          {
            kind: 'local',
            libraryId,
            folder: dir,
            files: [
              { path: path.join(dir, '01.mp3'), trackIndex: 1, durationSec: 80, mime: 'audio/mpeg', chapters: [{ title: 'One', start: 0, end: 80 }] },
              { path: path.join(dir, '02.mp3'), trackIndex: 2, durationSec: 80, mime: 'audio/mpeg', chapters: [{ title: 'Two', start: 0, end: 80 }] }
            ]
          }
        ]
      }
    ]
  })
  await User.create({ username: 'listener', passwordHash: await hashPassword('correct horse'), role: 'user' })
})
afterAll(() => sequelize.close())

describe('legacy app API', () => {
  it('answers ping and status without a login', async () => {
    expect((await request(app).get('/ping')).body).toEqual({ success: true })
    expect((await request(app).get('/status')).body).toMatchObject({ isInit: true, authMethods: ['local'] })
  })

  it('refuses a wrong password and requires a token', async () => {
    expect((await request(app).post('/login').send({ username: 'listener', password: 'nope' })).status).toBe(401)
    expect((await request(app).get('/api/libraries')).status).toBe(401)
    expect((await request(app).get('/api/libraries').set('Authorization', 'Bearer forged')).status).toBe(401)
  })

  it('logs in and lists libraries and items', async () => {
    const login = await request(app).post('/login').send({ username: 'listener', password: 'correct horse' })
    expect(login.status).toBe(200)
    token = login.body.user.token
    expect(login.body.userDefaultLibraryId).toBe(libraryId)

    const libs = await request(app).get('/api/libraries').set('Authorization', `Bearer ${token}`)
    expect(libs.body.libraries[0]).toMatchObject({ id: libraryId, name: 'Audiobooks', mediaType: 'book' })

    const items = await request(app).get(`/api/libraries/${libraryId}/items?limit=10`).set('Authorization', `Bearer ${token}`)
    expect(items.body.total).toBe(1)
    const item = items.body.results[0]
    itemId = item.id
    expect(item.media.metadata).toMatchObject({ title: 'Harbor Signal', authorName: 'Ada Example', narratorName: 'Sam Reader' })
    expect(item.media.duration).toBe(160)
    expect(item.media.tracks.map((t: { startOffset: number }) => t.startOffset)).toEqual([0, 80])
    expect(item.media.chapters.map((c: { start: number }) => c.start)).toEqual([0, 80])
  })

  it('plays, streams a track, syncs and reports progress', async () => {
    const auth = { Authorization: `Bearer ${token}` }
    const play = await request(app).post(`/api/items/${itemId}/play`).set(auth).send({ mediaPlayer: 'test' })
    expect(play.status).toBe(200)
    expect(play.body.audioTracks).toHaveLength(2)

    const track = await request(app).get(`${play.body.audioTracks[1].contentUrl}?token=${token}`).set('Range', 'bytes=0-9')
    expect(track.status).toBe(206)
    expect(track.body.length ?? Buffer.byteLength(track.text ?? '')).toBe(10)

    expect((await request(app).post(`/api/session/${play.body.id}/sync`).set(auth).send({ currentTime: 100 })).status).toBe(200)
    expect((await request(app).post(`/api/session/${play.body.id}/close`).set(auth).send({ currentTime: 120 })).status).toBe(200)
    expect((await request(app).post(`/api/session/${play.body.id}/sync`).set(auth).send({ currentTime: 1 })).status).toBe(404)

    const progress = await request(app).get(`/api/me/progress/${itemId}`).set(auth)
    expect(progress.body).toMatchObject({ libraryItemId: itemId, currentTime: 120, isFinished: false })
    expect(progress.body.progress).toBeCloseTo(0.75)

    const patched = await request(app).patch(`/api/me/progress/${itemId}`).set(auth).send({ currentTime: 160, duration: 160, isFinished: true })
    expect(patched.body).toMatchObject({ isFinished: true, progress: 1 })

    const me = await request(app).get('/api/me').set(auth)
    expect(me.body.mediaProgress).toHaveLength(1)
  })

  it('does not serve files that are not part of the item', async () => {
    const res = await request(app).get(`/api/items/${itemId}/file/00000000-0000-4000-8000-000000000000?token=${token}`)
    expect(res.status).toBe(404)
  })

  it('leaves the new API alone', async () => {
    expect((await request(app).get('/api/v2/about')).status).toBe(200)
  })
})
