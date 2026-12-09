import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { deflateSync } from 'node:zlib'
import { unzipSync, zipSync } from 'fflate'
import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { parseComicInfo } from '../src/comics/comicinfo.js'
import { defineComicJobs } from '../src/comics/jobs.js'
import { JobQueue } from '../src/jobs/queue.js'
import { ComicChapter, File, Library } from '../src/model/index.js'
import { BUILTIN_PLUGINS } from '../src/plugins/builtin/index.js'
import { PluginHost } from '../src/plugins/host.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

// Runs against a real extension host (started by CI as a container) through its built-in local
// catalogue, which reads CBZ files from a folder. No site extension is involved.
const URL_ENV = process.env.EXTENSION_HOST_URL
const LOCAL_DIR = process.env.EXTENSION_HOST_LOCAL_DIR
const USER = process.env.EXTENSION_HOST_USER ?? ''
const PASS = process.env.EXTENSION_HOST_PASSWORD ?? ''

/** A small solid-colour PNG, so every page is a real image. */
function png(width: number, height: number, shade: number) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (b: Buffer) => {
    let c = 0xffffffff
    for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type), data])
    const sum = Buffer.alloc(4)
    sum.writeUInt32BE(crc(body))
    return Buffer.concat([len, body, sum])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 0 // Greyscale.
  const raw = Buffer.alloc((width + 1) * height, shade)
  for (let y = 0; y < height; y++) raw[y * (width + 1)] = 0
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

const SERIES = 'Harbour Lights'
function writeChapter(n: number) {
  const dir = path.join(LOCAL_DIR!, SERIES)
  mkdirSync(dir, { recursive: true })
  chmodSync(dir, 0o777)
  const file = path.join(dir, `Chapter ${n}.cbz`)
  writeFileSync(file, zipSync({ '01.png': png(60, 90, 40 * n), '02.png': png(60, 90, 40 * n + 10) }))
  chmodSync(file, 0o666)
}

describe.skipIf(!URL_ENV || !LOCAL_DIR)('real extension host', () => {
  let sequelize: Sequelize
  let app: ReturnType<typeof createApp>
  let admin: Awaited<ReturnType<typeof userWithToken>>
  const plugins = new PluginHost({ folder: tempDir('real-host-plugins'), builtins: BUILTIN_PLUGINS, timeoutMs: 180_000 })
  const queue = new JobQueue()
  const mangaDir = tempDir('real-host-manga')
  let sourceId = ''
  let followId = ''

  beforeAll(async () => {
    writeChapter(1)
    writeChapter(2)
    sequelize = await freshDatabase()
    await plugins.discover()
    defineComicJobs(queue, sequelize, plugins, { reschedule: false })
    app = createApp(sequelize, { queue, plugins })
    admin = await userWithToken('real-host-admin')
    await Library.create({ name: 'Manga', type: 'manga', folders: [mangaDir] })
  })

  afterAll(async () => {
    await plugins.close()
    await sequelize.close()
  })

  it('connects and lists the local catalogue', async () => {
    const created = await request(app)
      .post('/api/v2/comics/sources')
      .set(admin.auth)
      .send({ pluginId: 'builtin.extension-host', settings: { url: URL_ENV, username: USER, password: PASS } })
      .expect(201)
    sourceId = created.body.id
    const test = await request(app).post(`/api/v2/comics/sources/${sourceId}/test`).set(admin.auth).expect(200)
    expect(test.body.ok, test.body.message).toBe(true)
    const cats = await request(app).get(`/api/v2/comics/sources/${sourceId}/catalogues`).set(admin.auth).expect(200)
    expect(cats.body.catalogues.map((c: { id: string }) => c.id)).toContain('0')
    const ext = await request(app).get(`/api/v2/comics/sources/${sourceId}/extensions`).set(admin.auth)
    expect(ext.status, JSON.stringify(ext.body)).toBe(200)
    expect(ext.body.supported).toBe(true)
  })

  it('follows a series and files its chapters as CBZ with ComicInfo.xml', async () => {
    const browse = await request(app).get(`/api/v2/comics/sources/${sourceId}/browse?catalogue=0&mode=popular`).set(admin.auth)
    expect(browse.status, JSON.stringify(browse.body)).toBe(200)
    const series = browse.body.items.find((i: { title: string }) => i.title === SERIES)
    expect(series, JSON.stringify(browse.body.items)).toBeTruthy()
    const cover = await request(app).get(series.coverUrl)
    expect([200, 404]).toContain(cover.status)
    const f = await request(app).post('/api/v2/comics/follows').set(admin.auth).send({ connectionId: sourceId, catalogueId: '0', seriesKey: series.key, monitor: 'all' })
    expect(f.status, JSON.stringify(f.body)).toBe(201)
    followId = f.body.follow.id
    await queue.drain()
    const rows = await ComicChapter.findAll({ where: { followId }, order: [['number', 'ASC']] })
    expect(rows.map((r) => [r.get('numberText'), r.get('status'), r.get('error')])).toEqual([
      ['1', 'downloaded', null],
      ['2', 'downloaded', null]
    ])
    const file = await File.findOne({ where: { holdingId: rows[1].get('holdingId') } })
    const entries = unzipSync(readFileSync(file!.get('path') as string))
    expect(Object.keys(entries).filter((n) => n.endsWith('.png'))).toHaveLength(2)
    expect(parseComicInfo(Buffer.from(entries['ComicInfo.xml']).toString('utf8'))).toMatchObject({ Series: SERIES, Number: '2', PageCount: 2 })
  })

  it('picks up a new chapter on the next check', async () => {
    writeChapter(3)
    await request(app).post(`/api/v2/comics/follows/${followId}/check`).set(admin.auth).expect(202)
    await queue.drain()
    const row = await ComicChapter.findOne({ where: { followId, numberText: '3' } })
    expect(row?.get('status'), String(row?.get('error'))).toBe('downloaded')
  })
})
