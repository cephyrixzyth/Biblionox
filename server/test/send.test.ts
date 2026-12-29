import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { unzipSync, zipSync } from 'fflate'
import nodemailer from 'nodemailer'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { hashPassword, issueToken, resetSigningKeyCache } from '../src/auth/index.js'
import { createSequelize } from '../src/db/index.js'
import { migrator } from '../src/db/migrate.js'
import { JobQueue } from '../src/jobs/queue.js'
import { addWork } from '../src/library/catalog.js'
import { File, initModels, Job, Library, User } from '../src/model/index.js'
import { tool } from '../src/acquisition/media.js'
import { defineDeviceJobs } from '../src/sync/jobs.js'
import { epubToKepub, kepubifyHtml, splitSentences } from '../src/sync/kepub.js'
import { setMailTransport } from '../src/sync/send.js'
import { makeEpub } from './helpers/epub.js'

const sequelize = createSequelize()
initModels(sequelize)
const queue = new JobQueue({ pollMs: 50 })
defineDeviceJobs(queue)
const app = createApp(sequelize, { queue })
const dir = mkdtempSync(path.join(tmpdir(), 'send-'))
process.env.CACHE_DIR = path.join(dir, 'cache')
// Nothing leaves the machine: the transport only builds the message.
const outbox: { to: string; subject: string; filename: string; size: number }[] = []
let token = ''
let fileId = ''

beforeAll(async () => {
  const umzug = migrator(sequelize)
  await umzug.down({ to: 0 })
  await umzug.up()
  resetSigningKeyCache()
  const stream = nodemailer.createTransport({ streamTransport: true, buffer: true })
  setMailTransport({
    sendMail: async (msg: { to: string; subject: string; attachments: { filename: string; path: string }[] }) => {
      const built = await stream.sendMail(msg)
      outbox.push({ to: msg.to, subject: msg.subject, filename: msg.attachments[0].filename, size: (built.message as Buffer).length })
      return { messageId: built.messageId }
    }
  } as never)
  process.env.SMTP_FROM = 'library@example.com'
  const user = await User.create({ username: 'reader', passwordHash: await hashPassword('reader password'), role: 'user' })
  token = await issueToken(user.get('id') as string)
  const lib = await Library.create({ name: 'Books', type: 'books', folders: [dir] })
  const p = path.join(dir, 'Quiet Harbor.epub')
  writeFileSync(p, makeEpub('Quiet Harbor'))
  await addWork(sequelize, { title: 'Quiet Harbor', editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId: lib.get('id') as string, files: [{ path: p }] }] }] })
  fileId = (await File.findOne({ where: { path: p } }))!.get('id') as string
  await queue.start()
})
afterAll(async () => {
  await queue.stop()
  setMailTransport(null)
  await sequelize.close()
})

async function finished(jobId: string) {
  for (let i = 0; i < 100; i++) {
    const job = await Job.findByPk(jobId)
    if (['done', 'failed'].includes(job!.get('status') as string)) return job!
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error('Job did not finish')
}

describe('send to device', () => {
  it('needs a valid address and format', async () => {
    const auth = { Authorization: `Bearer ${token}` }
    expect((await request(app).post('/api/v2/devices').set(auth).send({ kind: 'email', settings: { address: 'nope' } })).status).toBe(400)
    expect((await request(app).post('/api/v2/devices').set(auth).send({ kind: 'email', settings: { address: 'reader@example.com', format: 'mobi' } })).status).toBe(400)
  })

  it('converts to KEPUB and emails the book', async () => {
    const auth = { Authorization: `Bearer ${token}` }
    const made = await request(app).post('/api/v2/devices').set(auth).send({ kind: 'email', name: 'Kobo mail', settings: { address: 'reader@example.com', format: 'kepub' } })
    expect(made.status).toBe(201)
    const sent = await request(app).post(`/api/v2/devices/${made.body.id}/send`).set(auth).send({ fileId })
    expect(sent.status).toBe(202)
    const job = await finished(sent.body.jobId)
    expect(job.get('status')).toBe('done')
    expect(outbox).toEqual([expect.objectContaining({ to: 'reader@example.com', subject: 'Quiet Harbor.kepub.epub', filename: 'Quiet Harbor.kepub.epub' })])
  })

  it('mends an EPUB in the copy it sends, and leaves the library file alone', async () => {
    const auth = { Authorization: `Bearer ${token}` }
    const file = path.join(dir, 'Quiet Harbor.epub')
    const before = readFileSync(file)
    const made = await request(app).post('/api/v2/devices').set(auth).send({ kind: 'email', settings: { address: 'reader@example.com', format: 'epub' } })
    const sent = await request(app).post(`/api/v2/devices/${made.body.id}/send`).set(auth).send({ fileId })
    const job = await finished(sent.body.jobId)
    expect(outbox.at(-1)).toMatchObject({ filename: 'Quiet Harbor.epub' })
    // Its contents page doesn't say how it is encoded, so what went out is a mended copy.
    const { output } = job.get('state') as { output: string }
    expect(output).not.toBe(file)
    expect(Buffer.from(unzipSync(readFileSync(output))['OEBPS/nav.xhtml']).toString()).toContain('encoding="utf-8"')
    expect(readFileSync(file).equals(before)).toBe(true)
  })

  it.skipIf(!tool('ffmpeg'))('sends a copy with smaller pictures when asked', async () => {
    const auth = { Authorization: `Bearer ${token}` }
    const file = path.join(dir, 'Atlas.epub')
    const picture = path.join(dir, 'big.jpg')
    // Noise doesn't pack well, so this is a big picture.
    execFileSync(tool('ffmpeg')!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'nullsrc=s=3000x4000,geq=random(1)*255:128:128', '-frames:v', '1', '-q:v', '2', picture])
    const plain = unzipSync(makeEpub('Atlas'))
    writeFileSync(file, zipSync({ mimetype: [plain.mimetype, { level: 0 }], ...plain, 'OEBPS/map.jpg': readFileSync(picture), 'OEBPS/broken.jpg': new Uint8Array(100_000) }))
    const libraryId = (await Library.findOne())!.get('id') as string
    await addWork(sequelize, { title: 'Atlas', editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId, files: [{ path: file }] }] }] })
    const atlas = (await File.findOne({ where: { path: file } }))!.get('id') as string
    const made = await request(app).post('/api/v2/devices').set(auth).send({ kind: 'email', settings: { address: 'reader@example.com' } })
    expect(made.body.settings.small).toBe(false)
    const set = await request(app).patch(`/api/v2/devices/${made.body.id}`).set(auth).send({ settings: { small: true } })
    expect(set.body.settings).toMatchObject({ small: true, address: 'reader@example.com' })
    const sent = await request(app).post(`/api/v2/devices/${made.body.id}/send`).set(auth).send({ fileId: atlas })
    const job = await finished(sent.body.jobId)
    expect(job.get('status')).toBe('done')
    const { output, name } = job.get('state') as { output: string; name: string }
    expect(name).toBe('Atlas.epub')
    const out = readFileSync(output)
    expect(out.length).toBeLessThan(statSync(file).size / 2)
    // The first entry is the mimetype, stored as it is, as readers expect.
    expect(out.subarray(30, 58).toString()).toBe('mimetypeapplication/epub+zip')
    const inside = unzipSync(out)
    expect(Object.keys(inside).sort()).toEqual(Object.keys(unzipSync(readFileSync(file))).sort())
    // A picture that can't be read stays as it was.
    expect(inside['OEBPS/broken.jpg'].length).toBe(100_000)
  }, 60_000)

  it("says so when a conversion needs a converter that isn't set up", async () => {
    const auth = { Authorization: `Bearer ${token}` }
    const made = await request(app).post('/api/v2/devices').set(auth).send({ kind: 'email', settings: { address: 'reader@example.com', format: 'pdf' } })
    const sent = await request(app).post(`/api/v2/devices/${made.body.id}/send`).set(auth).send({ fileId })
    await queue.retry(sent.body.jobId).catch(() => undefined)
    for (let i = 0; i < 60; i++) {
      const job = await Job.findByPk(sent.body.jobId)
      if (job!.get('error')) {
        expect(job!.get('error')).toContain('EBOOK_CONVERT_PATH')
        return
      }
      await new Promise((r) => setTimeout(r, 50))
    }
    throw new Error('No error recorded')
  })

  it("only lets people use their own devices", async () => {
    const other = await User.create({ username: 'other', passwordHash: await hashPassword('other password'), role: 'user' })
    const otherToken = await issueToken(other.get('id') as string)
    const mine = await request(app).get('/api/v2/devices').set('Authorization', `Bearer ${token}`)
    const id = mine.body.devices[0].id
    expect((await request(app).post(`/api/v2/devices/${id}/send`).set('Authorization', `Bearer ${otherToken}`).send({ fileId })).status).toBe(404)
    expect((await request(app).delete(`/api/v2/devices/${id}`).set('Authorization', `Bearer ${otherToken}`)).status).toBe(404)
    expect((await request(app).get('/api/v2/devices').set('Authorization', `Bearer ${otherToken}`)).body.devices).toEqual([])
  })
})

describe('KEPUB conversion', () => {
  it('splits sentences and keeps quotes with them', () => {
    expect(splitSentences('One. "Two?" Three')).toEqual(['One. ', '"Two?" ', 'Three'])
  })

  it('leaves markup, scripts and preformatted text alone', () => {
    const out = kepubifyHtml(
      '<html><head><title>T. Title</title></head><body><p>Hi <em>there.</em> Bye.</p><pre>a. b.</pre><script>x("a. b.")</script><p><img src="a.png"/></p></body></html>'
    )
    expect(out).toBe(
      '<html><head><title>T. Title</title></head><body><div id="book-columns"><div id="book-inner"><p><span class="koboSpan" id="kobo.1.1">Hi</span> <em><span class="koboSpan" id="kobo.1.2">there.</span></em> <span class="koboSpan" id="kobo.1.3">Bye.</span></p><pre>a. b.</pre><script>x("a. b.")</script><p><span class="koboSpan" id="kobo.2.1"><img src="a.png"/></span></p></div></div></body></html>'
    )
    expect(kepubifyHtml(out)).toBe(out)
  })

  it('refuses something that is not an EPUB', () => {
    expect(() => epubToKepub(makeEpub('x').slice(0, 10))).toThrow()
  })
})
