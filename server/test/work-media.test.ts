import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { tool } from '../src/acquisition/media.js'
import { createApp } from '../src/app.js'
import { mergeWorks } from '../src/housekeeping/duplicates.js'
import { sweepMedia } from '../src/library/work-media.js'
import { Work } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

const dir = mkdtempSync(path.join(os.tmpdir(), 'bnx-media-'))
process.env.MEDIA_DIR = path.join(dir, 'media')
const sequelize = await freshDatabase()
const app = createApp(sequelize)
afterAll(async () => {
  await sequelize.close()
  delete process.env.MEDIA_DIR
  rmSync(dir, { recursive: true, force: true })
})
type Person = Awaited<ReturnType<typeof userWithToken>>
let ada: Person, ben: Person, cas: Person, book: string
beforeAll(async () => {
  ada = await userWithToken('ada')
  ben = await userWithToken('ben', 'user')
  cas = await userWithToken('cas', 'user')
  book = (await Work.create({ title: 'The Bell' })).get('id') as string
})
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const add = (who: Person, about: Record<string, string>, body: Buffer, work = book) => request(app).post(`/api/v2/works/${work}/media`).query(about).set(who.auth).set('Content-Type', 'application/octet-stream').send(body)
const list = async (who: Person, work = book) => (await request(app).get(`/api/v2/works/${work}/media`).set(who.auth)).body.items as { id: string; mine: boolean; by: string }[]
const files = () => readdirSync(process.env.MEDIA_DIR!)

it('keeps a picture to oneself until it is shared', async () => {
  expect((await request(app).get(`/api/v2/works/${book}/media`)).status).toBe(401)
  const made = await add(ben, { kind: 'picture', title: ' A  page ', place: 'page 40' }, PNG)
  expect(made.status).toBe(201)
  expect(made.body).toMatchObject({ kind: 'picture', title: 'A page', place: 'page 40', shared: false, mine: true, seconds: null })
  const { id } = made.body
  expect(await list(cas)).toEqual([])
  const file = (who: Person) => request(app).get(`/api/v2/media/${id}/file`).set(who.auth)
  expect((await file(cas)).status).toBe(404)
  expect((await file(ada)).status).toBe(404)
  expect(Buffer.compare((await file(ben)).body, PNG)).toBe(0)

  const change = (who: Person, body: object) => request(app).patch(`/api/v2/media/${id}`).set(who.auth).send(body)
  expect((await change(cas, { shared: true })).status).toBe(404)
  expect((await change(ben, { shared: true })).body).toMatchObject({ shared: true, title: 'A page' })
  expect(await list(cas)).toMatchObject([{ id, mine: false, by: 'ben' }])
  expect((await file(cas)).status).toBe(200)
  expect((await change(cas, { title: 'Mine now' })).status).toBe(404)

  // Someone else can't delete it; an admin can take down what is shared.
  const remove = (who: Person) => request(app).delete(`/api/v2/media/${id}`).set(who.auth)
  expect((await remove(cas)).status).toBe(404)
  expect(files()).toHaveLength(1)
  expect((await remove(ada)).status).toBe(204)
  expect(files()).toEqual([])
})

it('refuses what is neither, and leaves nothing behind', async () => {
  expect((await add(ben, { kind: 'film' }, PNG)).status).toBe(400)
  expect((await add(ben, { kind: 'picture' }, Buffer.from('<svg onload="alert(1)"></svg>'))).status).toBe(400)
  expect((await add(ben, { kind: 'picture' }, PNG, 'nonsense')).status).toBe(404)
  expect(files()).toEqual([])
})

it('moves with a merged book, and clears files nobody has any more', async () => {
  const other = (await Work.create({ title: 'The Bell, again' })).get('id') as string
  const { id } = (await add(ben, { kind: 'picture' }, PNG, other)).body
  await mergeWorks(sequelize, book, [other])
  expect(await list(ben)).toMatchObject([{ id }])

  const gone = (await Work.create({ title: 'Fog' })).get('id') as string
  const lost = (await add(ben, { kind: 'picture' }, PNG, gone)).body.id
  await Work.destroy({ where: { id: gone } })
  expect(await sweepMedia()).toBe(0)
  const old = new Date(Date.now() - 2 * 86_400_000)
  for (const f of files()) utimesSync(path.join(process.env.MEDIA_DIR!, f), old, old)
  expect(await sweepMedia()).toBe(1)
  expect(files()).toEqual([`${id}.png`])
  expect(existsSync(path.join(process.env.MEDIA_DIR!, `${lost}.png`))).toBe(false)
})

describe.skipIf(!tool('ffmpeg'))('recordings', () => {
  const ff = (...args: string[]) => spawnSync(tool('ffmpeg')!, ['-v', 'error', '-y', ...args]).status
  it('turns one into a sound every device plays, with its length and without its tags', async () => {
    const from = path.join(dir, 'said.webm')
    expect(ff('-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-metadata', 'title=Secret place', '-c:a', 'libopus', from)).toBe(0)
    const made = await add(ben, { kind: 'audio', title: 'Chapter one', shared: '1' }, readFileSync(from))
    expect(made.status).toBe(201)
    expect(made.body).toMatchObject({ kind: 'audio', seconds: 3, shared: true })
    const got = await request(app).get(`/api/v2/media/${made.body.id}/file`).set(cas.auth).set('Range', 'bytes=0-99')
    expect(got.status).toBe(206)
    expect(got.headers['content-type']).toContain('audio/mpeg')
    const kept = files().find((f) => f.endsWith('.mp3'))!
    expect(readFileSync(path.join(process.env.MEDIA_DIR!, kept)).includes('Secret place')).toBe(false)
  })
  it('does not open other files named by what was sent', async () => {
    const secret = path.join(dir, 'secret.wav')
    expect(ff('-f', 'lavfi', '-i', 'sine=duration=2', secret)).toBe(0)
    const before = files().length
    for (const list of [`#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\n${secret}\n#EXT-X-ENDLIST\n`, `ffconcat version 1.0\nfile '${secret.replace(/\\/g, '/')}'\n`]) {
      expect((await add(ben, { kind: 'audio' }, Buffer.from(list))).status).toBe(400)
    }
    writeFileSync(path.join(dir, 'x'), '')
    expect(files()).toHaveLength(before)
  })
})
