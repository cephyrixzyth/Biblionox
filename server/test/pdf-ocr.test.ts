import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { JobQueue } from '../src/jobs/queue.js'
import { addWork } from '../src/library/catalog.js'
import { File, User } from '../src/model/index.js'
import { definePdfOcrJobs, type PdfOcrWorker } from '../src/ocr/jobs.js'
import { freshDatabase, userWithToken } from './helpers.js'

const original = '%PDF-1.4\nimage-only fixture'
const output = '%PDF-1.4\nsearchable derivative fixture'

describe('PDF OCR', () => {
  let dir: string
  let source: string
  let fileId: string
  let db: Awaited<ReturnType<typeof freshDatabase>>
  let app: ReturnType<typeof createApp>
  let admin: Awaited<ReturnType<typeof userWithToken>>
  let guest: Awaited<ReturnType<typeof userWithToken>>
  const queue = new JobQueue()
  const worker: PdfOcrWorker = async ({ input, pdf }) => {
    expect(await readFile(input, 'utf8')).toBe(original)
    await writeFile(pdf, output)
    return { pages: 2, text: 'First known scanned page\fSecond lighthouse passage\f' }
  }

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'biblionox-ocr-'))
    source = path.join(dir, 'scanned.pdf')
    await writeFile(source, original)
    db = await freshDatabase()
    admin = await userWithToken('ocr-admin')
    guest = await userWithToken('ocr-guest', 'guest')
    await addWork(db, {
      title: 'Scanned fixture',
      editions: [{ format: 'ebook', holdings: [{ kind: 'local', files: [{ path: source, mime: 'application/pdf' }] }] }]
    })
    fileId = (await File.findOne({ where: { path: source } }))!.get('id') as string
    const ocr = { directory: path.join(dir, 'derivatives'), worker }
    definePdfOcrJobs(queue, db, ocr)
    app = createApp(db, { queue, pdfOcr: ocr })
  })

  afterAll(async () => {
    await db?.close()
    if (dir) await rm(dir, { recursive: true, force: true })
  })

  it('rejects writes from readers and reports when the worker is unavailable', async () => {
    const uri = `/api/v2/files/${fileId}/ocr`
    expect((await request(app).post(uri).set(guest.auth).send({})).status).toBe(403)
    const disabled = createApp(db)
    expect((await request(disabled).get(uri).set(admin.auth)).body).toMatchObject({ enabled: false })
    expect((await request(disabled).post(uri).set(admin.auth).send({})).status).toBe(503)
  })

  it('generates, indexes and promotes a derivative without changing the source', async () => {
    const uri = `/api/v2/files/${fileId}/ocr`
    const started = await request(app).post(uri).set(admin.auth).send({ language: 'eng' })
    expect(started.status).toBe(202)
    expect((await request(app).post(uri).set(admin.auth).send({})).body.jobId).toBe(started.body.jobId)
    await queue.drain()
    expect((await request(app).get(uri).set(admin.auth)).body).toMatchObject({ status: 'done', pages: 2, promoted: false })
    expect((await request(app).get(uri + '/read').set(guest.auth)).status).toBe(404)
    const searched = await request(app).get('/api/v2/search?q=lighthouse').set(guest.auth)
    expect(searched.body.inside).toEqual([expect.objectContaining({ fileId, href: 'page:2', snippet: expect.objectContaining({ match: 'lighthouse' }) })])
    expect((await request(app).post(uri + '/promote').set(admin.auth).send({})).status).toBe(200)
    expect((await request(app).get(uri + '/read').set(guest.auth)).headers['content-type']).toMatch(/pdf/)
    const download = await request(app).get(uri + '/download').set(admin.auth)
    expect(download.headers['content-disposition']).toContain('searchable.pdf')
    expect(download.body.toString()).toBe(output)
    expect(await readFile(source, 'utf8')).toBe(original)
    await User.update({ allLibraries: false }, { where: { username: 'ocr-guest' } })
    expect((await request(app).get(uri + '/read').set(guest.auth)).status).toBe(404)
    await writeFile(source, original + ' changed')
    expect((await request(app).get(uri).set(admin.auth)).body).toMatchObject({ status: 'stale' })
    expect((await request(app).get(uri + '/download').set(admin.auth)).status).toBe(404)
    expect((await request(app).get('/api/v2/search?q=lighthouse').set(admin.auth)).body.inside).toEqual([])
  })
})
