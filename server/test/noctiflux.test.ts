import { createHash, createHmac, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import http from 'node:http'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { defineNoctifluxJobs } from '../src/noctiflux/index.js'
import { downloadName, signRequest } from '../src/noctiflux/client.js'
import { fromNoctifluxPath, loadSettings, toNoctifluxPath } from '../src/noctiflux/config.js'
import { encoderFor, parseSrt, transcriptSections, loudnormFilter } from '../src/noctiflux/forge.js'
import { buildBlueprint } from '../src/noctiflux/flows.js'
import { swapIn } from '../src/noctiflux/swap.js'
import { defineInboxJobs, INBOX_SCAN_JOB, INBOX_SETTING } from '../src/housekeeping/inbox.js'
import { JobQueue } from '../src/jobs/queue.js'
import { addWork } from '../src/library/catalog.js'
import { BookText, Edition, File, NoctifluxRun, Holding, InboxItem, Library, Setting, Work } from '../src/model/index.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

const ffmpeg = spawnSync('ffmpeg', ['-version']).status === 0

/** What every EPUB and CBZ starts with. */
const ZIP = 'PK\x03\x04'

interface FakeFile {
  uid: string
  path: string
  flow: string
  status: string
  /** Where the result is on this machine; Noctiflux itself reports a path in its own work folder. */
  output: string | null
  reason: string | null
  vars: Record<string, string>
  size: number
  outSize: number
  outName?: string
}

/**
 * A stand-in Noctiflux: the signed desk API, a FileDrop portal and a Forge service, enough to
 * run each Biblionox action end to end. Paths under /hf/ are its view of the shared staging folder.
 */
class FakeNoctiflux {
  server!: http.Server
  url = ''
  token = 'test-api-token'
  forgeKey = 'forge-key'
  flows: { id: string; name: string; kind: string; enabled: boolean }[] = []
  files: FakeFile[] = []
  imported: Record<string, unknown>[] = []
  unsigned = 0
  drops: { token: string; name: string; flow: number; body: Buffer; status: string }[] = []
  forgeTasks: { id: string; task: string; payload: Record<string, unknown> }[] = []
  uploads = new Map<string, Buffer>()
  /** How many of the next "how is this file doing" questions get a server error. */
  flaky = 0
  /** Where the fake's /hf/ path points on this machine. */
  constructor(public readonly root: string) {}

  local(p: string) {
    return p.startsWith('/hf/') ? path.join(this.root, p.slice(4)) : p
  }

  async start() {
    this.server = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        try {
          this.handle(req, res, Buffer.concat(chunks))
        } catch (err) {
          res.writeHead(500).end(String(err))
        }
      })
    })
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r))
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
  }

  stop() {
    return new Promise<void>((r) => this.server.close(() => r()))
  }

  private json(res: http.ServerResponse, body: unknown, code = 200) {
    res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
  }

  private signed(req: http.IncomingMessage, body: Buffer) {
    const p = decodeURIComponent(req.url!.split('?')[0])
    const hashed = body.length ? createHash('sha256').update(body).digest('hex') : ''
    const want = createHmac('sha256', this.token).update([req.method, p, req.headers['x-timestamp'], req.headers['x-nonce'], hashed].join(':')).digest('hex')
    return req.headers['x-signature'] === want
  }

  /** What a blueprint does to a file: the book one makes an EPUB, the comic ones a CBZ, "Broken" fails, "Echo" changes nothing. */
  private process(f: FakeFile) {
    const flow = this.flows.find((x) => x.id === f.flow)
    const src = this.local(f.path)
    if (!flow || flow.name === 'Broken') {
      Object.assign(f, { status: 'failed', reason: 'Calibre could not read the book' })
      return
    }
    if (flow.name === 'Biblionox: Unpack archive') {
      const into = this.local(f.vars.BiblionoxUnpackTo)
      mkdirSync(into, { recursive: true })
      writeFileSync(path.join(into, 'Author - Unpacked Book.epub'), 'epub from archive')
      Object.assign(f, { status: 'done' })
      return
    }
    if (flow.name === 'Echo') {
      Object.assign(f, { status: 'done', output: src, outSize: f.size })
      return
    }
    // The result stays in the fake's own work folder, under a name that says nothing.
    const work = path.join(path.dirname(this.root), 'fake-work')
    mkdirSync(work, { recursive: true })
    const out = path.join(work, f.uid)
    writeFileSync(out, `${ZIP}${flow.name}: ${readFileSync(src, 'utf8')}`.slice(0, 20))
    Object.assign(f, { status: 'done', output: out, outSize: 20, outName: path.basename(f.path).replace(/\.[^.]+$/, '') + (/EPUB/.test(flow.name) ? '.epub' : '.cbz') })
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse, body: Buffer) {
    const url = new URL(req.url!, this.url)
    const p = url.pathname
    // Forge
    if (p.startsWith('/remote/') || p === '/v1/health') {
      if (p === '/v1/health') return this.json(res, { status: 'ok' })
      if (req.headers['x-api-key'] !== this.forgeKey) return res.writeHead(401).end()
      if (p === '/remote/upload') {
        const id = randomUUID()
        this.uploads.set(id, body)
        return this.json(res, { id })
      }
      const task = /^\/remote\/task\/([A-Za-z]+)$/.exec(p)
      if (task && req.method === 'POST') {
        const id = randomUUID()
        this.forgeTasks.push({ id, task: task[1], payload: JSON.parse(body.toString()) })
        return this.json(res, { id })
      }
      const state = /^\/remote\/task\/([0-9a-f-]{36})$/.exec(p)
      if (state) {
        const t = this.forgeTasks.find((x) => x.id === state[1])!
        const result =
          t.task === 'GenerateSubtitles'
            ? { Tracks: [{ Name: 'a.srt', Content: '1\n00:00:01,000 --> 00:00:03,000\nThe lighthouse keeper woke early.\n\n2\n00:01:30,500 --> 00:01:33,000\nShe climbed the stairs.\n' }] }
            : t.task === 'DetectLanguage'
              ? { DetectedLanguageCode: 'fra', Confidence: 0.9 }
              : { Filter: 'loudnorm=I=-18:TP=-1.5:LRA=11:measured_I=-30:measured_TP=-10:measured_LRA=3:measured_thresh=-40:offset=0.5:linear=true' }
        return this.json(res, { status: 2, result: JSON.stringify(result) })
      }
      return res.writeHead(404).end()
    }
    // FileDrop
    if (p === '/submit') {
      const token = randomUUID().replace(/-/g, '') + 'abcdefghijk'
      this.drops.push({ token, name: decodeURIComponent(String(req.headers['x-filename'])), flow: Number(req.headers['x-flow']), body, status: 'Complete' })
      return this.json(res, { token }, 201)
    }
    if (p === '/status' || p === '/download') {
      const token = new URLSearchParams(body.toString()).get('token')
      const d = this.drops.find((x) => x.token === token)
      if (!d) return res.writeHead(404).end()
      const name = d.name.replace(/\.[^.]+$/, '.epub')
      if (p === '/status') return this.json(res, { name: d.name, status: d.status, result: name })
      return res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(`${ZIP}uploaded epub`)
    }
    // Desk
    if (!this.signed(req, body)) {
      this.unsigned++
      return res.writeHead(401).end('Unauthorized: Invalid signature')
    }
    const data = body.length ? JSON.parse(body.toString()) : null
    if (p === '/api/status') return this.json(res, { queue: 0 })
    if (p === '/api/blueprints' && req.method === 'GET') return this.json(res, this.flows.map((f) => ({ ...f, steps: 2 })))
    if (p === '/api/blueprints/import') {
      const doc = data as { name: string; kind: string; enabled: boolean; steps: unknown[] }
      if (doc.format !== 'noctiflux.blueprint') return this.json(res, { error: 'Not a Noctiflux blueprint' }, 400)
      this.imported.push(doc)
      const stored = { id: randomUUID(), name: doc.name, kind: doc.kind, enabled: doc.enabled }
      this.flows.push(stored)
      return this.json(res, { ...doc, ...stored }, 201)
    }
    if (p === '/api/blueprints/delete') {
      this.flows = this.flows.filter((f) => !(data.ids as string[]).includes(f.id))
      return this.json(res, { deleted: data.ids })
    }
    const toggle = /^\/api\/blueprints\/([0-9a-f-]{36})\/(enable|disable)$/.exec(p)
    if (toggle) {
      const f = this.flows.find((x) => x.id === toggle[1])
      if (!f) return this.json(res, { error: 'No such blueprint' }, 404)
      f.enabled = toggle[2] === 'enable'
      return this.json(res, f)
    }
    if (p === '/api/files' && req.method === 'POST') {
      const f: FakeFile = { uid: randomUUID(), path: data.paths[0], flow: data.blueprint, status: 'queued', output: null, reason: null, vars: data.variables, size: 0, outSize: 0 }
      this.files.unshift(f)
      this.process(f)
      return res.writeHead(204).end()
    }
    // The search matches part of a path, as the real one does.
    if (p === '/api/files/search') return this.json(res, this.files.filter((f) => f.path.includes(data.path)).map((f) => ({ id: f.uid, path: f.path, status: f.status })))
    if (p === '/api/files/cancel') return res.writeHead(204).end()
    const dl = /^\/api\/files\/([0-9a-f-]{36})\/download$/.exec(p)
    if (dl) {
      const f = this.files.find((x) => x.uid === dl[1])!
      const name = f.outName ?? path.basename(f.path)
      return res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}` }).end(readFileSync(f.output ?? this.local(f.path)))
    }
    const one = /^\/api\/files\/([0-9a-f-]{36})$/.exec(p)
    if (one) {
      if (this.flaky > 0 && this.flaky--) return res.writeHead(503).end('restarting')
      const f = this.files.find((x) => x.uid === one[1])
      if (!f) return this.json(res, { error: 'No file has this id' }, 404)
      const flow = this.flows.find((x) => x.id === f.flow)
      // An untouched file reports itself as the output; a new one sits in the work folder.
      const output = f.output === null ? null : f.output === this.local(f.path) ? f.path : `/data/${f.uid.replace(/-/g, '')}/output`
      return this.json(res, { id: f.uid, path: f.path, status: f.status, output_path: output, failure: f.reason, original_bytes: f.size, final_bytes: f.outSize, blueprint: flow ? { id: flow.id, name: flow.name } : null })
    }
    return res.writeHead(404).end()
  }
}

describe('Noctiflux helpers', () => {
  it('signs requests the way Noctiflux checks them', () => {
    const body = Buffer.from('{"a":1}')
    const h = signRequest('secret', 'post', '/api/x%20y?ignored=1', body, 1700000000, 'n1')
    const want = createHmac('sha256', 'secret').update(`POST:/api/x y:1700000000:n1:${createHash('sha256').update(body).digest('hex')}`).digest('hex')
    expect(h).toEqual({ 'X-Timestamp': '1700000000', 'X-Nonce': 'n1', 'X-Signature': want })
    expect(signRequest('s', 'GET', '/api/status', null, 1, 'n')['X-Signature']).toBe(createHmac('sha256', 's').update('GET:/api/status:1:n:').digest('hex'))
  })

  it('maps paths both ways, longest mapping first, Windows targets with backslashes', () => {
    const maps = [
      { from: '/data/staging', to: '/mnt/user/appdata/biblionox/staging' },
      { from: '/data', to: '/mnt/user/appdata/biblionox' },
      { from: '/books', to: 'D:\\Books' }
    ]
    expect(toNoctifluxPath('/data/staging/r1/a.mobi', maps)).toBe('/mnt/user/appdata/biblionox/staging/r1/a.mobi')
    expect(toNoctifluxPath('/data/other/a.mobi', maps)).toBe('/mnt/user/appdata/biblionox/other/a.mobi')
    expect(toNoctifluxPath('/books/A/b.cbr', maps)).toBe('D:\\Books\\A\\b.cbr')
    expect(toNoctifluxPath('/elsewhere/x', maps)).toBe('/elsewhere/x')
    expect(fromNoctifluxPath('D:\\Books\\A\\b.cbz', maps)).toBe('/books/A/b.cbz')
    expect(fromNoctifluxPath('/mnt/user/appdata/biblionox/staging/r1/a.epub', maps)).toBe('/data/staging/r1/a.epub')
    expect(fromNoctifluxPath('/nowhere/a.epub', maps)).toBeNull()
    expect(fromNoctifluxPath('/same/a.epub', [])).toBe('/same/a.epub')
  })

  it("builds Biblionox's blueprints, none of them ending in a deliver step", () => {
    const settings = { comicMaxHeight: 1600, comicQuality: 70 }
    const elements = (action: Parameters<typeof buildBlueprint>[0]) => buildBlueprint(action, settings).steps.map((p) => p.element)
    expect(elements('ebook-epub')).toEqual(['book.input', 'book.convert'])
    expect(elements('comic-cbz')).toEqual(['book.input', 'comic.convert'])
    const shrink = buildBlueprint('comic-shrink', settings)
    expect(shrink).toMatchObject({ format: 'noctiflux.blueprint', name: 'Biblionox: Shrink comic pages', kind: 'process', enabled: true })
    expect(shrink.steps[0].routes).toEqual({ Done: shrink.steps[1].id })
    expect(shrink.steps[1].settings).toMatchObject({ format: 'CBZ', codec: 'webp', quality: 70, max_height: 1600 })
    const unpack = buildBlueprint('unpack', settings)
    expect(unpack.steps.map((p) => p.element)).toEqual(['file.input', 'archive.unpack'])
    expect(unpack.steps[1].settings).toEqual({ destination_path: '{BiblionoxUnpackTo}' })
  })

  it('reads the name of a download, and never a folder with it', () => {
    const named = (header: string) => downloadName(new Response('', { headers: { 'Content-Disposition': header } }))
    expect(named("attachment; filename*=UTF-8''Test%20Comic%20003.cbz")).toBe('Test Comic 003.cbz')
    expect(named('attachment; filename="plain.epub"')).toBe('plain.epub')
    expect(named("attachment; filename*=UTF-8''..%2F..%2Fetc%2Fpasswd")).toBe('passwd')
    expect(named('attachment')).toBeNull()
  })

  it('reads transcripts into timed search sections', () => {
    const cues = parseSrt('1\r\n00:00:01,000 --> 00:00:02,000\r\n<i>Hello</i> there\r\n\r\n2\n00:00:30,000 --> 00:00:31,000\nagain\n\n3\n01:02:05,250 --> 01:02:06,000\nlater\n')
    expect(cues).toEqual([
      { start: 1, text: 'Hello there' },
      { start: 30, text: 'again' },
      { start: 3725.25, text: 'later' }
    ])
    expect(transcriptSections(cues)).toEqual([
      { href: 't=1', chapter: '0:01', text: 'Hello there again' },
      { href: 't=3725', chapter: '1:02:05', text: 'later' }
    ])
  })

  it('builds a loudnorm filter from measurements when Forge sends no filter', () => {
    expect(loudnormFilter({ filter: 'loudnorm=I=-16' }, -18)).toBe('loudnorm=I=-16')
    expect(loudnormFilter({ input_i: -30, input_tp: -9, input_lra: 4, input_thresh: -41, target_offset: 0.2 }, -18)).toBe(
      'loudnorm=I=-18:TP=-1.5:LRA=11:measured_I=-30:measured_TP=-9:measured_LRA=4:measured_thresh=-41:offset=0.2:linear=true'
    )
    expect(() => loudnormFilter({}, -18)).toThrow(/measurements/)
  })
})

describe('putting a new file in place', () => {
  it('sets the old file aside only once the new one is beside it', async () => {
    const dir = tempDir('swap')
    const original = path.join(dir, 'Book.cbz')
    writeFileSync(original, 'old')
    // A result that never arrives leaves the book as it was, with nothing half-made beside it.
    await expect(swapIn(original, path.join(dir, 'missing.cbz'), original, true)).rejects.toThrow()
    expect(readdirSync(dir)).toEqual(['Book.cbz'])
    expect(readFileSync(original, 'utf8')).toBe('old')
    const result = path.join(dir, 'result.cbz')
    writeFileSync(result, 'new')
    const kept = await swapIn(original, result, original, true)
    expect(readFileSync(original, 'utf8')).toBe('new')
    expect(readFileSync(path.join(kept!, 'Book.cbz'), 'utf8')).toBe('old')
    expect(readdirSync(dir).sort()).toEqual(['.biblionox-originals', 'Book.cbz'])
    // A second file of the same book joins the first in one originals folder.
    const second = path.join(dir, 'Book 2.cbz')
    writeFileSync(second, 'old 2')
    writeFileSync(result, 'new 2')
    expect(await swapIn(second, result, second, true, kept)).toBe(kept)
    expect(readdirSync(kept!).sort()).toEqual(['Book 2.cbz', 'Book.cbz'])
  })
})

describe('the Noctiflux bridge', () => {
  let sequelize: Awaited<ReturnType<typeof freshDatabase>>
  let app: ReturnType<typeof createApp>
  let queue: JobQueue
  let fake: FakeNoctiflux
  let admin: Record<string, string>
  let member: Record<string, string>
  let guest: Record<string, string>
  let root = ''
  let staging = ''
  let books = ''
  let libraryId = ''

  async function book(title: string, format: 'ebook' | 'comic' | 'audiobook', files: string[]) {
    const folder = path.join(books, title)
    mkdirSync(folder, { recursive: true })
    for (const f of files) writeFileSync(path.join(folder, f), `${title} ${f} content`)
    const w = (await addWork(sequelize, {
      title,
      editions: [{ format, holdings: [{ kind: 'local', libraryId, folder, files: files.map((n, i) => ({ path: path.join(folder, n), mime: 'application/octet-stream', trackIndex: i, size: 10 })) }] }]
    })) as Work
    const h = await Holding.findOne({ include: [{ model: Edition, as: 'edition', where: { workId: w.get('id') } }] })
    const fs = await File.findAll({ where: { holdingId: h!.get('id') }, order: [['trackIndex', 'ASC']] })
    return { workId: w.get('id') as string, holdingId: h!.get('id') as string, fileIds: fs.map((f) => f.get('id') as string), folder }
  }

  const settle = async () => {
    await queue.drain()
  }

  beforeAll(async () => {
    process.env.NOCTIFLUX_TRANSCRIPTS_DIR = tempDir('transcripts')
    sequelize = await freshDatabase()
    root = tempDir('noctiflux')
    staging = path.join(root, 'staging')
    books = path.join(root, 'books')
    mkdirSync(staging, { recursive: true })
    fake = new FakeNoctiflux(staging)
    await fake.start()
    queue = new JobQueue({ pollMs: 20 })
    defineNoctifluxJobs(queue, sequelize)
    defineInboxJobs(queue, undefined, () => [])
    app = createApp(sequelize, { queue })
    libraryId = (await Library.create({ name: 'Books', type: 'books', folders: [books] })).get('id') as string
    admin = (await userWithToken('admin', 'admin')).auth
    member = (await userWithToken('member', 'user')).auth
    guest = (await userWithToken('guest', 'guest')).auth
  })
  afterAll(async () => {
    await fake.stop()
    await sequelize.close()
  })
  beforeEach(() => {
    fake.unsigned = 0
  })

  it('keeps settings for admins only, with the token encrypted and masked', async () => {
    await request(app).get('/api/v2/noctiflux/settings').set(member).expect(403)
    await request(app).put('/api/v2/noctiflux/settings').set(admin).send({ url: 'ftp://x' }).expect(400)
    await request(app).put('/api/v2/noctiflux/settings').set(admin).send({ stagingDir: 'relative' }).expect(400)
    const res = await request(app)
      .put('/api/v2/noctiflux/settings')
      .set(admin)
      .send({ enabled: true, url: fake.url, token: fake.token, stagingDir: staging, mappings: [{ from: staging, to: '/hf' }], forgeUrl: fake.url, forgeKey: fake.forgeKey, pollSec: 2 })
      .expect(200)
    expect(res.body.settings.token).toBe('••••••••')
    expect(res.body.settings.forgeKey).toBe('••••••••')
    const stored = String((await Setting.findByPk('noctiflux.settings'))!.get('value'))
    expect(stored).not.toContain(fake.token)
    // Sending the mask back keeps the token.
    await request(app).put('/api/v2/noctiflux/settings').set(admin).send({ token: '••••••••' }).expect(200)
    expect((await loadSettings()).token).toBe(fake.token)
  })

  it('tests the connection with signed requests', async () => {
    const res = await request(app).post('/api/v2/noctiflux/test').set(admin).expect(200)
    expect(res.body).toMatchObject({ desk: 'ok', forge: 'ok' })
    expect(fake.unsigned).toBe(0)
  })

  it("builds Biblionox's four blueprints, leaves the rest of Noctiflux alone, and picks one for each action", async () => {
    const starter = { id: randomUUID(), name: 'Comic to CBZ', kind: 'process', enabled: false }
    fake.flows.push(starter)
    const res = await request(app).post('/api/v2/noctiflux/install-flows').set(admin).send({}).expect(200)
    const outcomes = Object.fromEntries(res.body.report.map((r: { action: string; outcome: string }) => [r.action, r.outcome]))
    expect(outcomes).toEqual({ 'ebook-epub': 'built', 'comic-cbz': 'built', 'comic-shrink': 'built', unpack: 'built' })
    expect(fake.imported.map((f) => f.name)).toEqual(['Biblionox: Book to EPUB', 'Biblionox: Comic to CBZ', 'Biblionox: Shrink comic pages', 'Biblionox: Unpack archive'])
    // Noctiflux' own starter is neither used nor switched on.
    expect(starter.enabled).toBe(false)
    const s = await loadSettings()
    expect(s.actions['ebook-epub']?.flowName).toBe('Biblionox: Book to EPUB')
    expect(s.actions.unpack?.flowUid).toBe(fake.flows.find((f) => f.name === 'Biblionox: Unpack archive')!.id)
    // Running it again finds what is there instead of building twice.
    const again = await request(app).post('/api/v2/noctiflux/install-flows').set(admin).send({}).expect(200)
    expect(again.body.report.every((r: { outcome: string }) => r.outcome === 'found')).toBe(true)
    expect(fake.imported).toHaveLength(4)
    const flows = await request(app).get('/api/v2/noctiflux/flows').set(admin).expect(200)
    expect(flows.body.flows.map((f: { name: string }) => f.name)).toContain('Biblionox: Book to EPUB')
  })

  it('offers the actions that fit each file of a copy', async () => {
    const b = await book('Offer', 'ebook', ['Offer.mobi'])
    const res = await request(app).get(`/api/v2/noctiflux/holdings/${b.holdingId}`).set(member).expect(200)
    expect(res.body.files[0].actions).toEqual(['ebook-epub'])
  })

  it('turns a MOBI into an EPUB, keeping the original and the book', async () => {
    const b = await book('Night Train', 'ebook', ['Night Train.mobi'])
    await request(app).post('/api/v2/noctiflux/runs').set(guest).send({ action: 'ebook-epub', fileId: b.fileIds[0] }).expect(403)
    await request(app).post('/api/v2/noctiflux/runs').set(member).send({ action: 'comic-cbz', fileId: b.fileIds[0] }).expect(400)
    const res = await request(app).post('/api/v2/noctiflux/runs').set(member).send({ action: 'ebook-epub', fileId: b.fileIds[0] }).expect(202)
    // A second send while the first is going is refused.
    await request(app).post('/api/v2/noctiflux/runs').set(member).send({ action: 'ebook-epub', fileId: b.fileIds[0] }).expect(400)
    await settle()
    const run = await request(app).get(`/api/v2/noctiflux/runs/${res.body.run.id}`).set(member).expect(200)
    expect(run.body.run).toMatchObject({ status: 'done', error: null, resultName: 'Night Train.epub', finalSize: 20 })
    // Noctiflux was given the staged copy, through the mapping; never the library file.
    expect(fake.files[0].path).toMatch(/^\/hf\/[0-9a-f-]{36}\/Night Train\.mobi$/)
    expect(fake.files[0].vars.BiblionoxRun).toBe(res.body.run.id)
    const file = await File.findByPk(b.fileIds[0])
    expect(file!.get('path')).toBe(path.join(b.folder, 'Night Train.epub'))
    expect(file!.get('mime')).toBe('application/epub+zip')
    expect(readFileSync(path.join(b.folder, 'Night Train.epub'), 'utf8').startsWith('PK\x03\x04Biblionox: Book')).toBe(true)
    const kept = readdirSync(path.join(b.folder, '.biblionox-originals'))
    expect(readFileSync(path.join(b.folder, '.biblionox-originals', kept[0], 'Night Train.mobi'), 'utf8')).toBe('Night Train Night Train.mobi content')
    // The staging copy is gone.
    expect(readdirSync(staging).filter((n) => n !== 'transcripts')).toEqual([])
    expect(fake.unsigned).toBe(0)
  })

  it("leaves the book alone when the flow fails, and says Noctiflux' reason", async () => {
    const b = await book('Broken Book', 'ebook', ['Broken Book.azw3'])
    const broken = randomUUID()
    fake.flows.push({ id: broken, name: 'Broken', kind: 'process', enabled: true })
    const res = await request(app).post('/api/v2/noctiflux/runs').set(admin).send({ action: 'custom', fileId: b.fileIds[0], flowUid: broken }).expect(202)
    await settle()
    const run = await NoctifluxRun.findByPk(res.body.run.id)
    expect(run!.get('status')).toBe('failed')
    expect(run!.get('error')).toBe('Noctiflux: Calibre could not read the book')
    expect((await File.findByPk(b.fileIds[0]))!.get('path')).toBe(path.join(b.folder, 'Broken Book.azw3'))
    expect(existsSync(path.join(b.folder, 'Broken Book.azw3'))).toBe(true)
    expect(existsSync(path.join(staging, res.body.run.id))).toBe(false)
    // Only admins can run any flow.
    await request(app).post('/api/v2/noctiflux/runs').set(member).send({ action: 'custom', fileId: b.fileIds[0], flowUid: broken }).expect(403)
  })

  it('leaves the book alone when Noctiflux hands back the file it was given', async () => {
    const b = await book('Same Again', 'ebook', ['Same Again.mobi'])
    const echo = randomUUID()
    fake.flows.push({ id: echo, name: 'Echo', kind: 'process', enabled: true })
    const res = await request(app).post('/api/v2/noctiflux/runs').set(admin).send({ action: 'ebook-epub', fileId: b.fileIds[0], flowUid: echo }).expect(202)
    await settle()
    const run = await NoctifluxRun.findByPk(res.body.run.id)
    expect(run!.get('status')).toBe('failed')
    expect(run!.get('error')).toMatch(/without making a \.epub file/)
    expect(readdirSync(b.folder)).toEqual(['Same Again.mobi'])
  })

  it('shrinks a comic and counts the space saved', async () => {
    const b = await book('Big Comic', 'comic', ['Big Comic.cbz'])
    writeFileSync(path.join(b.folder, 'Big Comic.cbz'), 'x'.repeat(5000))
    await request(app).post('/api/v2/noctiflux/runs').set(member).send({ action: 'comic-shrink', fileId: b.fileIds[0] }).expect(202)
    await settle()
    const file = await File.findByPk(b.fileIds[0])
    expect(file!.get('path')).toBe(path.join(b.folder, 'Big Comic.cbz'))
    expect(Number(file!.get('size'))).toBe(20)
    const runs = await request(app).get('/api/v2/noctiflux/runs').set(admin).expect(200)
    expect(runs.body.saved.byAction['comic-shrink']).toEqual({ runs: 1, saved: 5000 - 20 })
  })

  it('runs an action on a whole library', async () => {
    const one = await book('Bulk One', 'comic', ['Bulk One.cbr'])
    const two = await book('Bulk Two', 'comic', ['Bulk Two.cb7'])
    const res = await request(app).post('/api/v2/noctiflux/bulk').set(admin).send({ action: 'comic-cbz', libraryId }).expect(202)
    expect(res.body.started).toBe(2)
    await settle()
    expect((await File.findByPk(one.fileIds[0]))!.get('path')).toBe(path.join(one.folder, 'Bulk One.cbz'))
    expect((await File.findByPk(two.fileIds[0]))!.get('path')).toBe(path.join(two.folder, 'Bulk Two.cbz'))
    await request(app).post('/api/v2/noctiflux/bulk').set(member).send({ action: 'comic-cbz', libraryId }).expect(403)
  })

  it('uploads through FileDrop when the servers share no folders', async () => {
    const s = await loadSettings()
    await request(app)
      .put('/api/v2/noctiflux/settings')
      .set(admin)
      .send({ transport: 'upload', dropUrl: fake.url, actions: { 'ebook-epub': { ...s.actions['ebook-epub'], dropFlow: 7 } } })
      .expect(200)
    const b = await book('Far Away', 'ebook', ['Far Away.mobi'])
    await request(app).post('/api/v2/noctiflux/runs').set(member).send({ action: 'ebook-epub', fileId: b.fileIds[0] }).expect(202)
    await settle()
    expect(fake.drops.at(-1)).toMatchObject({ name: 'Far Away.mobi', flow: 7 })
    expect(fake.drops.at(-1)!.body.toString()).toBe('Far Away Far Away.mobi content')
    expect(readFileSync(path.join(b.folder, 'Far Away.epub'), 'utf8')).toBe(`${ZIP}uploaded epub`)
    await request(app).put('/api/v2/noctiflux/settings').set(admin).send({ transport: 'shared' }).expect(200)
  })

  it('converts and unpacks files in the inbox before they are added', async () => {
    const inbox = path.join(staging, 'inbox')
    mkdirSync(inbox, { recursive: true })
    await Setting.upsert({ key: INBOX_SETTING, value: inbox })
    writeFileSync(path.join(inbox, 'Writer - Comic One.cbr'), 'rar comic')
    writeFileSync(path.join(inbox, 'Pack.zip'), 'zip')
    await request(app).put('/api/v2/noctiflux/settings').set(admin).send({ inbox: { unpack: true, comics: true } }).expect(200)
    await queue.enqueue(INBOX_SCAN_JOB, {})
    await settle()
    const items = (await InboxItem.findAll()).map((i) => path.relative(inbox, i.get('path') as string)).sort()
    expect(items).toEqual([path.join('Pack', 'Author - Unpacked Book.epub'), 'Writer - Comic One.cbz'])
    // The originals wait in the inbox's originals folder, and nothing is sent twice.
    expect(existsSync(path.join(inbox, 'Pack.zip'))).toBe(false)
    expect(existsSync(path.join(inbox, 'Writer - Comic One.cbr'))).toBe(false)
    const runs = await NoctifluxRun.count({ where: { fileId: null } })
    await queue.enqueue(INBOX_SCAN_JOB, {})
    await settle()
    expect(await NoctifluxRun.count({ where: { fileId: null } })).toBe(runs)
    await request(app).put('/api/v2/noctiflux/settings').set(admin).send({ inbox: { unpack: false, comics: false } }).expect(200)
  })

  it('keeps waiting when Noctiflux is restarting, instead of failing the run', async () => {
    const b = await book('Slow Boat', 'ebook', ['Slow Boat.mobi'])
    fake.flaky = 1
    const res = await request(app).post('/api/v2/noctiflux/runs').set(member).send({ action: 'ebook-epub', fileId: b.fileIds[0] }).expect(202)
    await settle()
    expect(fake.flaky).toBe(0)
    expect((await NoctifluxRun.findByPk(res.body.run.id))!.get('status')).toBe('done')
    expect(existsSync(path.join(b.folder, 'Slow Boat.epub'))).toBe(true)
  })

  it("doesn't send an inbox file that failed again until it changes or the settings are saved", async () => {
    const inbox = path.join(staging, 'inbox')
    const before = (await request(app).get('/api/v2/noctiflux/settings').set(admin).expect(200)).body.settings.actions['ebook-epub']
    const broken = fake.flows.find((f) => f.name === 'Broken')!.id
    writeFileSync(path.join(inbox, 'Writer - Bad File.mobi'), 'not a book')
    await request(app).put('/api/v2/noctiflux/settings').set(admin).send({ inbox: { ebooks: true }, actions: { 'ebook-epub': { flowUid: broken } } }).expect(200)
    const failed = () => NoctifluxRun.count({ where: { sourcePath: path.join(inbox, 'Writer - Bad File.mobi'), status: 'failed' } })
    for (let i = 0; i < 2; i++) {
      await queue.enqueue(INBOX_SCAN_JOB, {})
      await settle()
    }
    expect(await failed()).toBe(1)
    // The file is still there to be added as it is.
    expect(existsSync(path.join(inbox, 'Writer - Bad File.mobi'))).toBe(true)
    // A changed file is tried again.
    writeFileSync(path.join(inbox, 'Writer - Bad File.mobi'), 'not a book, second try')
    await queue.enqueue(INBOX_SCAN_JOB, {})
    await settle()
    expect(await failed()).toBe(2)
    rmSync(path.join(inbox, 'Writer - Bad File.mobi'))
    await request(app).put('/api/v2/noctiflux/settings').set(admin).send({ inbox: { ebooks: false }, actions: { 'ebook-epub': before } }).expect(200)
  })

  it('transcribes an audiobook with Forge and makes it searchable', async () => {
    const b = await book('Lighthouse', 'audiobook', ['01.mp3', '02.mp3'])
    const offer = await request(app).get(`/api/v2/noctiflux/holdings/${b.holdingId}`).set(member).expect(200)
    expect(offer.body.files[0].actions).toEqual(['transcript', 'language', 'loudness'])
    expect(offer.body.files[1].actions).toEqual([])
    await request(app).post('/api/v2/noctiflux/runs').set(member).send({ action: 'transcript', fileId: b.fileIds[0] }).expect(202)
    await settle()
    const tasks = fake.forgeTasks.filter((t) => t.task === 'GenerateSubtitles')
    expect(tasks).toHaveLength(2)
    expect(tasks[0].payload).toMatchObject({ fullSubtitles: true, fileGuid: expect.any(String) })
    const srt = await request(app).get(`/api/v2/noctiflux/transcripts/${b.fileIds[1]}`).set(member).expect(200)
    expect(srt.text).toContain('lighthouse keeper')
    const passages = await BookText.findAll({ where: { workId: b.workId }, order: [['seq', 'ASC']] })
    expect(passages.map((p) => p.get('href'))).toContain('t=1')
    expect(passages.map((p) => p.get('href'))).toContain('t=90')
  })

  it('detects the spoken language and fills it in when the book has none', async () => {
    const b = await book('Le Phare', 'audiobook', ['01.mp3'])
    const res = await request(app).post('/api/v2/noctiflux/runs').set(member).send({ action: 'language', fileId: b.fileIds[0] }).expect(202)
    await settle()
    const run = await NoctifluxRun.findByPk(res.body.run.id)
    expect(run!.get('summary')).toBe('Spoken language: fra')
    const h = await Holding.findByPk(b.holdingId)
    expect((await Edition.findByPk(h!.get('editionId') as string))!.get('language')).toBe('fra')
  })

  it.skipIf(!ffmpeg)('evens out the loudness with the measurement Forge made', async () => {
    const b = await book('Quiet Book', 'audiobook', ['01.mp3'])
    const file = path.join(b.folder, '01.mp3')
    spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3:sample_rate=22050', '-af', 'volume=0.05', '-c:a', 'libmp3lame', '-b:a', '32k', file])
    const res = await request(app).post('/api/v2/noctiflux/runs').set(member).send({ action: 'loudness', fileId: b.fileIds[0] }).expect(202)
    await settle()
    const run = await NoctifluxRun.findByPk(res.body.run.id)
    expect(run!.get('error')).toBeNull()
    expect(run!.get('status')).toBe('done')
    expect(existsSync(file)).toBe(true)
    const originals = path.join(b.folder, '.biblionox-originals')
    expect(readdirSync(originals)).toHaveLength(1)
    // Written again as it was encoded, not at a fixed size and a higher sample rate.
    const shape = JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=sample_rate,bit_rate', '-of', 'json', file]).stdout.toString()) as { streams: { sample_rate: string; bit_rate: string }[] }
    expect(shape.streams[0].bit_rate).toBe('32000')
    expect(shape.streams[0].sample_rate).toBe('22050')
  })

  it('keeps the size and sample rate of a file whose loudness is evened out', () => {
    expect(encoderFor('.mp3', { bitRate: 64_000, sampleRate: 44_100 })).toEqual(['-c:a', 'libmp3lame', '-b:a', '64k', '-ar', '44100'])
    expect(encoderFor('.m4b', { bitRate: 900_000 })).toEqual(['-c:a', 'aac', '-b:a', '320k'])
    expect(encoderFor('.opus', { bitRate: 8_000 })).toEqual(['-c:a', 'libopus', '-b:a', '16k'])
    expect(encoderFor('.m4b')).toEqual(['-c:a', 'aac', '-b:a', '96k'])
    expect(encoderFor('.flac', { bitRate: 700_000, sampleRate: 48_000 })).toEqual(['-c:a', 'flac', '-ar', '48000'])
  })

  it('cancels a run that has not started', async () => {
    const b = await book('Stop Me', 'ebook', ['Stop Me.mobi'])
    const res = await request(app).post('/api/v2/noctiflux/runs').set(member).send({ action: 'ebook-epub', fileId: b.fileIds[0] }).expect(202)
    const out = await request(app).post(`/api/v2/noctiflux/runs/${res.body.run.id}/cancel`).set(member).expect(200)
    expect(out.body.run.status).toBe('cancelled')
    await settle()
    expect((await File.findByPk(b.fileIds[0]))!.get('path')).toBe(path.join(b.folder, 'Stop Me.mobi'))
  })

  it('does without Noctiflux while it is turned off', async () => {
    await request(app).put('/api/v2/noctiflux/settings').set(admin).send({ enabled: false }).expect(200)
    // Only Noctiflux can do a PDF; a MOBI is no trouble here.
    const b = await book('Off', 'ebook', ['Off.pdf', 'Off.mobi'])
    await request(app).post('/api/v2/noctiflux/runs').set(member).send({ action: 'ebook-epub', fileId: b.fileIds[0] }).expect(400)
    const offer = await request(app).get(`/api/v2/noctiflux/holdings/${b.holdingId}`).set(member).expect(200)
    expect(offer.body).toMatchObject({ custom: false, files: [{ actions: [] }, { actions: ['ebook-epub'] }] })
  })
})
