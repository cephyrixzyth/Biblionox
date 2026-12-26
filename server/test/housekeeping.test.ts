import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Sequelize } from 'sequelize'
import { createApp } from '../src/app.js'
import { applyHealthFix, healthReport } from '../src/housekeeping/health.js'
import { sizeFromBuffer } from '../src/housekeeping/image-size.js'
import { defineInboxJobs, guessFromName, INBOX_SCAN_JOB } from '../src/housekeeping/inbox.js'
import { defineHousekeepingJobs } from '../src/housekeeping/jobs.js'
import { recoverFileMoves } from '../src/housekeeping/rename.js'
import { renderTemplate, safeSegment, templateProblems } from '../src/housekeeping/template.js'
import { JobQueue } from '../src/jobs/queue.js'
import { addWork } from '../src/library/catalog.js'
import { File, FileBatch, FileOperation, Holding, Library, Series, Work } from '../src/model/index.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let admin: Awaited<ReturnType<typeof userWithToken>>
const queue = new JobQueue({ pollMs: 20 })
// drain() alone runs due jobs; start() would add a background poller racing it.
const run = () => queue.drain()

beforeAll(async () => {
  sequelize = await freshDatabase()
  defineInboxJobs(queue, undefined, () => [])
  defineHousekeepingJobs(queue)
  app = createApp(sequelize, { queue })
  admin = await userWithToken('admin')
})
afterAll(() => sequelize.close())

const touch = (p: string, body: string | Buffer = 'x') => {
  mkdirSync(path.dirname(p), { recursive: true })
  writeFileSync(p, body)
}

describe('templates and names', () => {
  it('renders optional parts and safe segments', () => {
    const t = '{author}/[{series}/][{position} - ]{title}'
    expect(renderTemplate(t, { author: 'Mira Vale', title: 'Salt: Roads?', series: 'Coast', position: '2' })).toEqual(['Mira Vale', 'Coast', '2 - Salt Roads'])
    expect(renderTemplate(t, { author: 'Mira Vale', title: 'Alone' })).toEqual(['Mira Vale', 'Alone'])
    expect(renderTemplate('{author}/{title}', { author: 'A/B', title: 'T' })).toEqual(['A-B', 'T'])
    expect(safeSegment('con')).toBe('con_')
    expect(safeSegment('Ends with dots...')).toBe('Ends with dots')
    expect(templateProblems('{author}/{nope}')).toEqual(['Unknown field {nope}', 'The template needs {title}, or books would land in the same folder'])
    expect(templateProblems('../{title}')).toHaveLength(1)
  })

  it('guesses from file names', () => {
    expect(guessFromName('Mira Vale - The Lantern Orchard.epub')).toEqual({ authors: ['Mira Vale'], title: 'The Lantern Orchard' })
    expect(guessFromName('The Lantern Orchard (Unabridged)')).toEqual({ authors: [], title: 'The Lantern Orchard' })
    expect(guessFromName('Mira Vale - Coast 2 - Salt Roads.m4b')).toEqual({ authors: ['Mira Vale'], title: 'Salt Roads', series: 'Coast', position: '2' })
    expect(guessFromName('Coast #3 - Tide Bells.epub')).toMatchObject({ title: 'Tide Bells', series: 'Coast', position: '3' })
    expect(guessFromName('Tide Bells (Mira Vale) [retail].epub')).toEqual({ title: 'Tide Bells', authors: ['Mira Vale'] })
  })

  it('reads image sizes from headers', () => {
    const png = Buffer.alloc(24)
    png.writeUInt32BE(0x89504e47, 0)
    png.writeUInt32BE(200, 16)
    png.writeUInt32BE(300, 20)
    expect(sizeFromBuffer(png)).toEqual({ width: 200, height: 300 })
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0x58, 0x01, 0x90, 0x03])
    expect(sizeFromBuffer(jpeg)).toEqual({ width: 400, height: 600 })
  })
})

describe('inbox, rename and undo', () => {
  let root = ''
  let inbox = ''
  let libraryId = ''

  beforeAll(async () => {
    const base = tempDir('inbox')
    root = path.join(base, 'library')
    inbox = path.join(base, 'inbox')
    mkdirSync(root, { recursive: true })
    touch(path.join(inbox, 'Mira Vale - The Lantern Orchard.epub'), 'epub-bytes')
    touch(path.join(inbox, 'Salt Roads', '01.mp3'), 'a')
    touch(path.join(inbox, 'Salt Roads', '02.mp3'), 'b')
    touch(
      path.join(inbox, 'Salt Roads', 'metadata.opf'),
      `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf"><dc:title>Salt Roads</dc:title><dc:creator opf:role="aut">Mira Vale</dc:creator><meta name="calibre:series" content="Coast"/><meta name="calibre:series_index" content="2"/></metadata></package>`
    )
    libraryId = (await Library.create({ name: 'Books', type: 'books', folders: [root] })).get('id') as string
  })

  it('scans the inbox folder into items', async () => {
    expect((await request(app).put('/api/v2/inbox/folder').set(admin.auth).send({ folder: 'relative' })).status).toBe(400)
    await request(app).put('/api/v2/inbox/folder').set(admin.auth).send({ folder: inbox })
    expect((await request(app).post('/api/v2/inbox/scan').set(admin.auth)).status).toBe(202)
    await run()
    const list = await request(app).get('/api/v2/inbox').set(admin.auth)
    expect(list.body.items).toHaveLength(2)
    const audio = list.body.items.find((i: { format: string }) => i.format === 'audiobook')
    expect(audio.detected).toMatchObject({ title: 'Salt Roads', authors: ['Mira Vale'], series: 'Coast', position: '2', from: 'sidecar' })
    expect(audio.detected.files).toHaveLength(2)
    // A second scan finds nothing new.
    await queue.enqueue(INBOX_SCAN_JOB, {})
    await run()
    expect((await request(app).get('/api/v2/inbox').set(admin.auth)).body.items).toHaveLength(2)
  })

  it('accepts items into the library, filed by the template', async () => {
    const items = (await request(app).get('/api/v2/inbox').set(admin.auth)).body.items as { id: string; format: string; detected: { title: string } }[]
    const ebook = items.find((i) => i.format === 'ebook')!
    const audio = items.find((i) => i.format === 'audiobook')!
    const sheet = await request(app).get(`/api/v2/inbox/${ebook.id}`).set(admin.auth)
    expect(sheet.body.libraries[0].template).toContain('{title}')

    const comics = (await Library.create({ name: 'Comics', type: 'comics', folders: [] })).get('id')
    expect((await request(app).post(`/api/v2/inbox/${ebook.id}/accept`).set(admin.auth).send({ libraryId: comics, title: 'X' })).body.error).toMatch(/can't hold/)

    const a = await request(app).post(`/api/v2/inbox/${ebook.id}/accept`).set(admin.auth).send({ libraryId, title: 'The Lantern Orchard', authors: ['Mira Vale'] })
    expect(a.status).toBe(200)
    expect(existsSync(path.join(root, 'Mira Vale', 'The Lantern Orchard', 'Mira Vale - The Lantern Orchard.epub'))).toBe(true)
    expect(existsSync(inbox)).toBe(true)

    const b = await request(app)
      .post(`/api/v2/inbox/${audio.id}/accept`)
      .set(admin.auth)
      .send({ libraryId, title: 'Salt Roads', authors: ['Mira Vale'], series: 'Coast', position: '2' })
    expect(b.status).toBe(200)
    const moved = path.join(root, 'Mira Vale', 'Coast', '2 - Salt Roads')
    expect(readFileSync(path.join(moved, '02.mp3'), 'utf8')).toBe('b')
    expect(existsSync(path.join(moved, 'metadata.opf'))).toBe(true)
    expect(existsSync(path.join(inbox, 'Salt Roads'))).toBe(false)
    const files = await File.findAll({ where: { holdingId: (await File.findOne({ where: { path: path.join(moved, '01.mp3') } }))!.get('holdingId') } })
    expect(files).toHaveLength(2)
    expect((await request(app).get('/api/v2/inbox').set(admin.auth)).body.items).toHaveLength(0)
  })

  it('previews and applies a new template, then undoes it newest first', async () => {
    const preview = await request(app).post('/api/v2/rename/preview').set(admin.auth).send({ libraryId, template: '{author}/{title}' })
    expect(preview.body.total).toBe(1)
    expect(preview.body.unchanged).toBe(1)
    expect(preview.body.moves[0].toFolder).toBe(path.join(root, 'Mira Vale', 'Salt Roads'))
    expect((await request(app).post('/api/v2/rename/preview').set(admin.auth).send({ libraryId, template: '{nope}' })).status).toBe(400)

    expect((await request(app).post('/api/v2/rename/apply').set(admin.auth).send({ libraryId, template: '{author}/{title}' })).status).toBe(202)
    await run()
    expect(existsSync(path.join(root, 'Mira Vale', 'Salt Roads', '01.mp3'))).toBe(true)
    expect(existsSync(path.join(root, 'Mira Vale', 'Coast'))).toBe(false)

    const history = (await request(app).get('/api/v2/rename/history').set(admin.auth)).body.batches
    expect(history.map((b: { kind: string }) => b.kind)).toEqual(['rename', 'inbox', 'inbox'])
    expect((await request(app).post('/api/v2/rename/undo').set(admin.auth).send({ batchId: history[1].id })).status).toBe(400)

    expect((await request(app).post('/api/v2/rename/undo').set(admin.auth)).body.status).toBe('undone')
    expect(existsSync(path.join(root, 'Mira Vale', 'Coast', '2 - Salt Roads', '01.mp3'))).toBe(true)

    // Undoing the inbox accept puts the files back in the inbox and the item back on the list.
    await request(app).post('/api/v2/rename/undo').set(admin.auth)
    expect(existsSync(path.join(inbox, 'Salt Roads', '01.mp3'))).toBe(true)
    expect(await Work.count({ where: { title: 'Salt Roads' } })).toBe(0)
    expect((await request(app).get('/api/v2/inbox').set(admin.auth)).body.items).toHaveLength(1)
    expect(await FileBatch.count({ where: { status: 'applied' } })).toBe(1)
  })

  it('puts files back at startup when the server stopped in the middle of a rename', async () => {
    const from = path.join(root, 'Mira Vale', 'The Lantern Orchard')
    const to = path.join(root, 'Shelf', 'The Lantern Orchard')
    const file = (await File.findOne({ where: { path: path.join(from, 'Mira Vale - The Lantern Orchard.epub') } }))!
    // What a rename leaves when the server is killed after the move and before the database knows.
    const batch = await FileBatch.create({ kind: 'rename', label: 'Renamed 1 book', status: 'pending', count: 1 })
    await FileOperation.create({ batchId: batch.get('id'), seq: 0, holdingId: file.get('holdingId'), fileId: null, fromPath: from, toPath: to, fromFolder: from, toFolder: to })
    mkdirSync(path.dirname(to), { recursive: true })
    renameSync(from, to)
    expect((await request(app).get('/api/v2/rename/history').set(admin.auth)).body.batches.some((b: { id: string }) => b.id === batch.get('id'))).toBe(false)

    expect(await recoverFileMoves()).toBe(1)
    expect(existsSync(file.get('path') as string)).toBe(true)
    expect(existsSync(path.join(root, 'Shelf'))).toBe(false)
    expect(await FileBatch.count({ where: { status: 'pending' } })).toBe(0)
    expect(await recoverFileMoves()).toBe(0)
  })

  it('adds a book once when the same inbox item is accepted twice at the same moment', async () => {
    const item = ((await request(app).get('/api/v2/inbox').set(admin.auth)).body.items as { id: string }[])[0]
    const send = () => request(app).post(`/api/v2/inbox/${item.id}/accept`).set(admin.auth).send({ libraryId, title: 'Salt Roads', authors: ['Mira Vale'] })
    const answers = await Promise.all([send(), send()])
    expect(answers.map((a) => a.status).sort()).toEqual([200, 400])
    expect(await Work.count({ where: { title: 'Salt Roads' } })).toBe(1)
    expect(existsSync(path.join(root, 'Mira Vale', 'Salt Roads', '01.mp3'))).toBe(true)
    expect(await Holding.count({ where: { folder: path.join(root, 'Mira Vale', 'Salt Roads') } })).toBe(1)
  })

  it('flags a destination that is already taken', async () => {
    mkdirSync(path.join(root, 'Elsewhere', 'The Lantern Orchard'), { recursive: true })
    const preview = await request(app).post('/api/v2/rename/preview').set(admin.auth).send({ libraryId, template: 'Elsewhere/{title}' })
    expect(preview.body.conflicts).toBe(1)
    // By title: the order two books come back in differs between databases.
    expect(preview.body.moves.find((m: { title: string }) => m.title === 'The Lantern Orchard').conflict).toMatch(/already exists/)
  })

  it('gives a loose file a folder of its own inside the one it is in, and leaves a folder with other files alone', async () => {
    const top = tempDir('loose')
    const loose = path.join(top, 'Loose Pages.epub')
    const tidy = path.join(top, 'Ada Example', 'Kept Straight.epub')
    const shared = path.join(top, 'Ben Sample', 'With Notes.epub')
    for (const p of [loose, tidy, shared, path.join(top, 'Ben Sample', 'cover.jpg')]) touch(p)
    const lib = await Library.create({ name: 'Loose', type: 'books', folders: [top] })
    const id = lib.get('id') as string
    for (const [title, author, file] of [['Loose Pages', 'Cy Author', loose], ['Kept Straight', 'Ada Example', tidy], ['With Notes', 'Ben Sample', shared]])
      await addWork(sequelize, { title, contributors: [{ name: author, role: 'author' }], editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId: id, folder: path.dirname(file), files: [{ path: file }] }] }] })
    const body = { libraryId: id, template: '{author}/{title}' }
    const { moves } = (await request(app).post('/api/v2/rename/preview').set(admin.auth).send(body).expect(200)).body
    const conflicts = Object.fromEntries(moves.map((m: { title: string; conflict?: string }) => [m.title, m.conflict ?? null]))
    expect(conflicts).toEqual({ 'Loose Pages': null, 'Kept Straight': null, 'With Notes': expect.stringContaining('holds other files') })
    await request(app).post('/api/v2/rename/apply').set(admin.auth).send(body).expect(202)
    await run()
    expect(existsSync(path.join(top, 'Cy Author', 'Loose Pages', 'Loose Pages.epub'))).toBe(true)
    expect(existsSync(path.join(top, 'Ada Example', 'Kept Straight', 'Kept Straight.epub'))).toBe(true)
    expect(existsSync(shared)).toBe(true)
    await request(app).post('/api/v2/rename/undo').set(admin.auth).expect(200)
    expect([loose, tidy, shared].map((p) => existsSync(p))).toEqual([true, true, true])
  })
})

describe('health', () => {
  it('finds problems and fixes them', async () => {
    const dir = tempDir('health')
    const cover = Buffer.alloc(24)
    cover.writeUInt32BE(0x89504e47, 0)
    cover.writeUInt32BE(120, 16)
    cover.writeUInt32BE(180, 20)
    touch(path.join(dir, 'a', 'cover.png'), cover)
    touch(path.join(dir, 'a', 'book.epub'), 'same')
    touch(path.join(dir, 'b', 'book.epub'), 'same')
    touch(path.join(dir, 'c', 'empty.mp3'), '')
    const a = await addWork(sequelize, {
      title: 'Tide Bells',
      description: 'Waves.',
      contributors: [{ name: 'Mira Vale', role: 'author' }],
      series: [{ name: 'Harbour', position: '1' }],
      editions: [{ format: 'ebook', holdings: [{ kind: 'local', folder: path.join(dir, 'a'), files: [{ path: path.join(dir, 'a', 'cover.png'), mime: 'image/png' }, { path: path.join(dir, 'a', 'book.epub'), contentHash: 'h1' }] }] }]
    })
    await addWork(sequelize, {
      title: 'Tide Bells copy',
      series: [{ name: 'Harbour', position: '4' }],
      editions: [{ format: 'ebook', holdings: [{ kind: 'local', folder: path.join(dir, 'b'), files: [{ path: path.join(dir, 'b', 'book.epub'), contentHash: 'h1' }] }] }]
    })
    await addWork(sequelize, {
      title: 'Quiet Track',
      editions: [{ format: 'audiobook', holdings: [{ kind: 'local', folder: path.join(dir, 'c'), files: [{ path: path.join(dir, 'c', 'empty.mp3'), size: 0 }, { path: path.join(dir, 'c', 'gone.mp3'), size: 10 }] }] }]
    })

    // A book nobody has looked for a cover for yet isn't called coverless; looking settles it.
    const quiet = (await Work.findOne({ where: { title: 'Quiet Track' } }))!.get('id') as string
    expect((await healthReport(['missing-metadata'])).find((i) => i.workIds[0] === quiet)!.detail).toBe('No description, author')
    await request(app).get(`/api/v2/works/${quiet}/cover`).set(admin.auth)

    const res = await request(app).get('/api/v2/health').set(admin.auth)
    const ids = res.body.issues.map((i: { id: string }) => i.id) as string[]
    expect(ids).toContain(`small-cover:${a.get('id')}`)
    const dupIssue = res.body.issues.find((i: { kind: string }) => i.kind === 'duplicate')
    expect(dupIssue.title).toBe('Tide Bells')
    const gap = res.body.issues.find((i: { kind: string; title: string }) => i.kind === 'series-gap' && i.title === 'Harbour')
    expect(gap.detail).toBe('Missing books 2, 3')
    const broken = res.body.issues.find((i: { kind: string }) => i.kind === 'broken-audio')
    expect(broken.detail).toMatch(/2 tracks: empty file, file missing/)
    const missing = res.body.issues.find((i: { id: string }) => i.id.startsWith('missing-metadata:') && i.title === 'Quiet Track')
    expect(missing.detail).toBe('No description, author, cover')

    await request(app).post('/api/v2/health/fix').set(admin.auth).send({ issueId: gap.id, fix: 'monitor-series' })
    expect((await Series.findByPk(gap.seriesId))!.get('monitored')).toBe(true)
    // Identical files are found as duplicates; merging them is done on the Duplicates page.
    const [group] = (await request(app).get('/api/v2/duplicates').set(admin.auth)).body.groups
    expect(group.reason).toBe('same-file')
    const dup = await request(app)
      .post('/api/v2/duplicates/merge')
      .set(admin.auth)
      .send({ keep: a.get('id'), workIds: group.books.map((b: { id: string }) => b.id), removeHoldingIds: group.removeSuggested })
    expect(dup.body.message).toMatch(/Merged 2 books into one, removed 1 copy/)
    expect(existsSync(path.join(dir, 'b', 'book.epub'))).toBe(true)
    await request(app).post('/api/v2/health/fix').set(admin.auth).send({ issueId: missing.id, fix: 'ignore' })
    const after = (await healthReport()).map((i) => i.id)
    expect(after).not.toContain(dupIssue.id)
    expect(after).not.toContain(missing.id)
    await request(app).delete(`/api/v2/health/ignored/${encodeURIComponent(missing.id)}`).set(admin.auth)
    expect((await healthReport(['missing-metadata'])).map((i) => i.id)).toContain(missing.id)

    const brokenIssue = (await healthReport(['broken-audio']))[0]
    await expect(applyHealthFix(brokenIssue, 'remove-missing')).rejects.toThrow(/does not apply/)
    expect((await request(app).post('/api/v2/health/fix').set(admin.auth).send({ issueId: 'duplicate:nope', fix: 'ignore' })).status).toBe(404)
  })
})
