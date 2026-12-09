import type { AlignJobStatus, AlignRequest, AlignResult } from '@biblionox/sdk'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { readFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { JobQueue } from '../src/jobs/queue.js'
import { addWork } from '../src/library/catalog.js'
import { File, Library, ReadAlong } from '../src/model/index.js'
import { AlignerClient } from '../src/readalong/client.js'
import { defineReadAlongJobs } from '../src/readalong/jobs.js'
import { clock } from '../src/readalong/export.js'
import { normalizeLanguage } from '../src/readalong/store.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

const xhtml = (body: string) => `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>c</title></head><body>${body}</body></html>`
const SENTENCES = [
  ['The keeper woke early.', 'She lit the lamp.'],
  ['The storm came.', 'The light held.']
]

function bookEpub(): Uint8Array {
  return zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8('<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    'OPS/package.opf': strToU8(
      '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">x</dc:identifier><dc:title>Keeper</dc:title><dc:language>en</dc:language></metadata><manifest><item id="c1" href="text/c1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="text/c2.xhtml" media-type="application/xhtml+xml" /><item id="img" href="cover.png" media-type="image/png"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>'
    ),
    'OPS/text/c1.xhtml': strToU8(xhtml(`<p>${SENTENCES[0].join(' ')}</p>`)),
    'OPS/text/c2.xhtml': strToU8(xhtml(`<p>${SENTENCES[1].join(' ')}</p>`)),
    'OPS/cover.png': new Uint8Array([137, 80, 78, 71])
  })
}

/** What the alignment service would return for bookEpub with one chapter per track. */
function alignResult(language: string): AlignResult {
  const sentences = SENTENCES.flatMap((list, c) =>
    list.map((text, i) => ({ id: `c${c + 1}-s${i}`, href: `OPS/text/c${c + 1}.xhtml`, text, track: c, start: i * 2.5, end: (i + 1) * 2.5, kind: 'matched' as const }))
  )
  const markup = Object.fromEntries(
    SENTENCES.map((list, c) => [`OPS/text/c${c + 1}.xhtml`, xhtml(`<p>${list.map((t, i) => `<span id="c${c + 1}-s${i}">${t}</span>`).join(' ')}</p>`)])
  )
  return {
    map: {
      version: 1,
      language,
      granularity: 'sentence',
      model: 'quartznet15x5',
      tracks: [
        { name: '0001.mp3', duration: 5 },
        { name: '0002.m4b', duration: 5 }
      ],
      chapters: SENTENCES.map((l, c) => ({ href: `OPS/text/c${c + 1}.xhtml`, title: null, status: 'aligned', sentences: 2, matched: 2, score: 95 })),
      sentences,
      stats: { sentences: 4, matched: 4, interpolated: 0, unread: 0, audioSeconds: 10, alignedSeconds: 10 }
    },
    markup
  }
}

/** A stand-in for the alignment service, scripted per test. */
class FakeAligner {
  jobs = new Map<string, { req: AlignRequest; polls: number }>()
  submits: AlignRequest[] = []
  removed: string[] = []
  cancelled: string[] = []
  failWith: string | null = null
  forgetOnce = false
  server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const send = (code: number, data: unknown) => {
        res.writeHead(code, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(data))
      }
      if (req.headers.authorization !== 'Bearer s3cret') return send(401, { error: 'token' })
      const [, , id, action] = (req.url ?? '').split('/')
      if (req.method === 'GET' && req.url === '/health') return send(200, { status: 'ok', version: '1', busy: false })
      if (req.method === 'POST' && req.url === '/jobs') {
        const r = JSON.parse(body) as AlignRequest
        this.submits.push(r)
        this.jobs.set(r.id, { req: r, polls: 0 })
        return send(202, { id: r.id, status: 'queued', stage: null, progress: 0, error: null })
      }
      const job = this.jobs.get(id)
      if (req.method === 'DELETE') {
        this.removed.push(id)
        this.jobs.delete(id)
        return send(200, { removed: true })
      }
      if (!job) return send(404, { error: 'No such job' })
      if (req.method === 'POST' && action === 'cancel') {
        this.cancelled.push(id)
        return send(200, {})
      }
      if (req.method === 'GET' && action === 'result') return send(200, alignResult(job.req.language))
      if (this.forgetOnce) {
        this.forgetOnce = false
        this.jobs.delete(id)
        return send(404, { error: 'No such job' })
      }
      job.polls++
      const status: AlignJobStatus = this.failWith
        ? { id, status: 'failed', stage: 'emit', progress: 0.3, error: this.failWith }
        : job.polls < 2
          ? { id, status: 'running', stage: 'emit', progress: 0.5, error: null }
          : { id, status: 'done', stage: 'map', progress: 1, error: null }
      send(200, status)
    })
  })
}

const dir = tempDir('readalong')
const fake = new FakeAligner()
let sequelize: Awaited<ReturnType<typeof freshDatabase>>
let queue: JobQueue
let app: ReturnType<typeof createApp>
let admin: Awaited<ReturnType<typeof userWithToken>>
let reader: Awaited<ReturnType<typeof userWithToken>>
let workId = ''
let audioPaths: string[] = []

beforeAll(async () => {
  sequelize = await freshDatabase()
  await new Promise<void>((r) => fake.server.listen(0, '127.0.0.1', r))
  const aligner = new AlignerClient(`http://127.0.0.1:${(fake.server.address() as AddressInfo).port}`, 's3cret')
  queue = new JobQueue()
  defineReadAlongJobs(queue, aligner)
  app = createApp(sequelize, { queue, aligner })
  admin = await userWithToken('admin', 'admin')
  reader = await userWithToken('reader', 'user')
  const lib = await Library.create({ name: 'Books', type: 'books', folders: [dir] })
  const epubPath = path.join(dir, 'keeper.epub')
  writeFileSync(epubPath, bookEpub())
  audioPaths = [path.join(dir, 'keeper-1.mp3'), path.join(dir, 'keeper-2.m4b')]
  audioPaths.forEach((p, i) => writeFileSync(p, Buffer.alloc(3000 + i, i + 1)))
  const work = await addWork(sequelize, {
    title: 'The Keeper',
    editions: [
      { format: 'ebook', language: 'eng', holdings: [{ kind: 'local', libraryId: lib.get('id'), files: [{ path: epubPath, size: 1000 }] }] },
      {
        format: 'audiobook',
        holdings: [
          {
            kind: 'local',
            libraryId: lib.get('id'),
            // Listed out of order on purpose: track order decides.
            files: [
              { path: audioPaths[1], size: 3001, trackIndex: 2, durationSec: 5 },
              { path: audioPaths[0], size: 3000, trackIndex: 1, durationSec: 5 }
            ]
          }
        ]
      }
    ]
  })
  workId = work.get('id') as string
})

afterAll(async () => {
  fake.server.close()
  await sequelize.close()
})

beforeEach(async () => {
  await ReadAlong.destroy({ where: {} })
  fake.failWith = null
  fake.forgetOnce = false
  fake.submits = []
})

async function create(body: Record<string, unknown> = {}) {
  const res = await request(app).post(`/api/v2/works/${workId}/readalongs`).set(admin.auth).send({ ...body, pollMs: 1 })
  return res
}

/** Runs the queued job with quick polling. */
async function runJobs() {
  const { Job } = await import('../src/model/index.js')
  for (const j of await Job.findAll({ where: { type: 'readalong.align', status: 'queued' } })) await j.update({ payload: { ...(j.get('payload') as object), pollMs: 1 } })
  await queue.drain()
}

describe('read-along', () => {
  it('aligns an ebook with its audiobook through the alignment service and serves the sync map', async () => {
    const res = await create()
    expect(res.status).toBe(202)
    expect(res.body).toMatchObject({ state: 'queued', language: 'en', hasMap: false })
    await runJobs()
    expect(fake.submits).toHaveLength(1)
    expect(fake.submits[0].audioPaths).toEqual(audioPaths)
    expect(fake.submits[0].language).toBe('en')

    const list = await request(app).get(`/api/v2/works/${workId}/readalongs`).set(reader.auth)
    expect(list.body.configured).toBe(true)
    const ra = list.body.readAlongs[0]
    expect(ra).toMatchObject({ state: 'ready', hasMap: true, progress: 1, model: 'quartznet15x5', error: null })
    expect(ra.stats.matched).toBe(4)
    // The service's working files are freed once the map is stored.
    expect(fake.removed).toContain(fake.submits[0].id)

    const map = await request(app).get(`/api/v2/readalongs/${ra.id}/map`).set(reader.auth)
    expect(map.status).toBe(200)
    const files = await File.findAll()
    const idOf = (p: string) => files.find((f) => f.get('path') === p)!.get('id')
    expect(map.body.audioFileIds).toEqual(audioPaths.map(idOf))
    expect(map.body.map.sentences.map((s: { text: string }) => s.text)).toEqual(SENTENCES.flat())
    const again = await request(app).get(`/api/v2/readalongs/${ra.id}/map`).set(reader.auth).set('If-None-Match', map.headers.etag)
    expect(again.status).toBe(304)
  })

  it('marks a read-along stale when an audio file changes', async () => {
    await create()
    await runJobs()
    await File.update({ size: 9999 }, { where: { path: audioPaths[1] } })
    const list = await request(app).get(`/api/v2/works/${workId}/readalongs`).set(admin.auth)
    expect(list.body.readAlongs[0]).toMatchObject({ state: 'stale', hasMap: true })
    await File.update({ size: 3001 }, { where: { path: audioPaths[1] } })
  })

  it('sends the job again when the alignment service forgot it', async () => {
    fake.forgetOnce = true
    await create()
    await runJobs()
    expect(fake.submits).toHaveLength(2)
    expect(fake.submits[1].id).toBe(fake.submits[0].id)
    const ra = (await request(app).get(`/api/v2/works/${workId}/readalongs`).set(admin.auth)).body.readAlongs[0]
    expect(ra.state).toBe('ready')
  })

  it('shows why an alignment failed, and can be started again', async () => {
    fake.failWith = 'No sentence could be matched to the audio.'
    const res = await create()
    await runJobs()
    const ra = (await request(app).get(`/api/v2/readalongs/${res.body.id}`).set(admin.auth)).body
    expect(ra).toMatchObject({ state: 'failed', hasMap: false })
    expect(ra.error).toContain('No sentence could be matched')
    fake.failWith = null
    const retry = await create()
    expect(retry.status).toBe(202)
    expect(retry.body.id).toBe(res.body.id)
    await runJobs()
    expect((await request(app).get(`/api/v2/readalongs/${res.body.id}`).set(admin.auth)).body.state).toBe('ready')
  })

  it('refuses a second run while one is going, and only admins start them', async () => {
    expect((await request(app).post(`/api/v2/works/${workId}/readalongs`).set(reader.auth).send({})).status).toBe(403)
    await create()
    const second = await create()
    expect(second.status).toBe(409)
    await runJobs()
  })

  it('exports an EPUB 3 with media overlays that point at the stored audio', async () => {
    const id = (await create()).body.id
    await runJobs()
    const res = await request(app)
      .get(`/api/v2/readalongs/${id}/epub`)
      .set(reader.auth)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = []
        r.on('data', (c: Buffer) => chunks.push(c))
        r.on('end', () => cb(null, Buffer.concat(chunks)))
      })
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toContain('application/epub+zip')
    const body = res.body as Buffer
    // The mimetype comes first and is stored, as the EPUB container format requires.
    expect(body.subarray(30, 38).toString()).toBe('mimetype')
    const zip = unzipSync(new Uint8Array(body))
    expect(strFromU8(zip.mimetype)).toBe('application/epub+zip')
    const opf = strFromU8(zip['OPS/package.opf'])
    expect(opf).toMatch(/<item id="c1" href="text\/c1.xhtml" media-type="application\/xhtml\+xml" media-overlay="bnx-overlay-1"\/>/)
    expect(opf).toContain('media-overlay="bnx-overlay-2"/>')
    expect(opf).toContain('<item id="bnx-overlay-1" href="MediaOverlays/c1-1.smil" media-type="application/smil+xml"/>')
    expect(opf).toContain('<item id="bnx-audio-2" href="Audio/0002.m4b" media-type="audio/mp4"/>')
    expect(opf).toContain('<meta property="media:duration">00:00:10.000</meta>')
    expect(opf).toContain('<meta property="media:active-class">-epub-media-overlay-active</meta>')
    const smil = strFromU8(zip['OPS/MediaOverlays/c1-1.smil'])
    expect(smil).toContain('epub:textref="../text/c1.xhtml"')
    expect(smil).toContain('<text src="../text/c1.xhtml#c1-s1"/><audio src="../Audio/0001.mp3" clipBegin="00:00:02.500" clipEnd="00:00:05.000"/>')
    const chapter = strFromU8(zip['OPS/text/c2.xhtml'])
    expect(chapter).toContain('<span id="c2-s0">The storm came.</span>')
    expect(chapter).toContain('href="../Styles/read-along.css"')
    expect(zip['OPS/cover.png']).toEqual(new Uint8Array([137, 80, 78, 71]))
    expect(Buffer.from(zip['OPS/Audio/0002.m4b']).equals(readFileSync(audioPaths[1]))).toBe(true)
  })

  it('deletes a read-along and frees the service', async () => {
    const id = (await create()).body.id
    await runJobs()
    expect((await request(app).delete(`/api/v2/readalongs/${id}`).set(admin.auth)).status).toBe(200)
    expect((await request(app).get(`/api/v2/readalongs/${id}/map`).set(admin.auth)).status).toBe(404)
  })

  it('says when read-along is not set up', async () => {
    const bare = createApp(sequelize, { queue })
    const res = await request(bare).post(`/api/v2/works/${workId}/readalongs`).set(admin.auth).send({})
    expect(res.status).toBe(400)
    expect(res.body.error).toContain('ALIGNER_URL')
    expect((await request(bare).get(`/api/v2/works/${workId}/readalongs`).set(admin.auth)).body.configured).toBe(false)
    expect((await request(app).get('/api/v2/readalong/service').set(admin.auth)).body).toMatchObject({ configured: true, reachable: true })
  })

  it('formats clock values and languages', () => {
    expect(clock(3723.25)).toBe('01:02:03.250')
    expect(normalizeLanguage('eng')).toBe('en')
    expect(normalizeLanguage('en-GB')).toBe('en-GB')
    expect(normalizeLanguage('Français')).toBe('en')
    expect(normalizeLanguage('German')).toBe('de')
  })
})
