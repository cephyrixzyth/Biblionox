import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { strToU8, unzipSync, zipSync } from 'fflate'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { shrinkCbz } from '../src/comics/shrink.js'
import { defineInboxJobs, INBOX_SCAN_JOB, INBOX_SETTING } from '../src/housekeeping/inbox.js'
import { JobQueue } from '../src/jobs/queue.js'
import { offloadAlone } from '../src/jobs/offload.js'
import { addWork } from '../src/library/catalog.js'
import { laterPart, placeOf, unpackArchive } from '../src/library/unpack.js'
import { Edition, File, Holding, InboxItem, Library, NoctifluxRun, Setting, type Work } from '../src/model/index.js'
import { defaults, workerFor } from '../src/noctiflux/config.js'
import { defineNoctifluxJobs } from '../src/noctiflux/index.js'
import { inboxActionFor } from '../src/noctiflux/runs.js'
import { png, rar5, tar, zip, type Entries } from './helpers/archives.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

process.env.CACHE_DIR = tempDir('file-work-cache')
process.env.NOCTIFLUX_STAGING_DIR = tempDir('file-work-staging')

const fixture = path.join(import.meta.dirname, 'fixtures', 'pages.cb7')
const ROOMY = 1024 ** 3
const listed = (dir: string) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/')).sort()

/** A page with enough going on in it that a photo-like format can save something. */
async function page(width: number, height: number, format: 'jpeg' | 'png' = 'png'): Promise<Uint8Array> {
  const c = createCanvas(width, height)
  const pen = c.getContext('2d')
  // A little grain on a soft ground, as in a scan.
  const dots = pen.createImageData(width, height)
  let seed = 7
  for (let i = 0; i < dots.data.length; i += 4) {
    seed = (seed * 16_807) % 2_147_483_647
    dots.data.set([90 + (i % 97) + (seed % 12), 120 + (seed % 9), 150 + (seed % 7), 255], i)
  }
  pen.putImageData(dots, 0, 0)
  return new Uint8Array(format === 'png' ? await c.encode('png') : await c.encode('jpeg', 98))
}

/** The same JPEG with a note that it is to be shown turned. */
function turned(jpeg: Uint8Array): Uint8Array {
  const exif = Buffer.from('457869660000' + '4d4d002a00000008' + '0001' + '011200030000000100060000' + '00000000', 'hex')
  const head = Buffer.from([0xff, 0xe1, 0, 0])
  head.writeUInt16BE(exif.length + 2, 2)
  return new Uint8Array(Buffer.concat([jpeg.subarray(0, 2), head, exif, jpeg.subarray(2)]))
}

describe('unpacking an archive', () => {
  const FILES: Entries = {
    'Tides/Author - Tides.epub': strToU8('a book'.repeat(500)),
    'Tides/notes.txt': strToU8('hello'),
    'Tides/empty.nfo': new Uint8Array(),
    '__MACOSX/._x': strToU8('x'),
    '.hidden': strToU8('x')
  }
  const wanted = ['Tides/Author - Tides.epub', 'Tides/empty.nfo', 'Tides/notes.txt']

  it.each([
    ['zip', zip],
    ['rar', rar5]
  ])('takes everything out of a %s', async (ext, make) => {
    const dir = tempDir('unpack')
    const file = path.join(dir, `a.${ext}`)
    writeFileSync(file, make(FILES))
    const into = path.join(dir, 'out')
    expect(await unpackArchive(file, into, ROOMY)).toEqual({ files: 3, comic: false })
    expect(listed(into)).toEqual(wanted)
    expect(readFileSync(path.join(into, 'Tides/Author - Tides.epub'), 'utf8')).toBe('a book'.repeat(500))
  })

  it('reads a compressed 7z, and tells a comic by its pages', async () => {
    const into = path.join(tempDir('unpack'), 'out')
    expect(await unpackArchive(fixture, into, ROOMY)).toEqual({ files: 5, comic: true })
  })

  it('never writes outside the folder', () => {
    expect(placeOf('../../etc/passwd')).toBeNull()
    expect(placeOf('a/../../b')).toBeNull()
    expect(placeOf('C:\\Windows\\x.dll')).toBeNull()
    expect(placeOf('/abs/book.epub')).toBe(path.join('abs', 'book.epub'))
    expect(placeOf('a\\b: c?.epub')).toBe(path.join('a', 'b c.epub'))
  })

  it('refuses a damaged archive, one that needs a password, and one that is too big', async () => {
    const dir = tempDir('unpack')
    const out = () => path.join(tempDir('unpack'), 'out')
    const good = Buffer.from(zipSync({ 'a.txt': [strToU8('some text that is stored'), { level: 0 }] }))
    const bad = Buffer.from(good)
    bad[bad.indexOf('stored')] ^= 0xff
    const file = path.join(dir, 'a.zip')
    writeFileSync(file, bad)
    await expect(unpackArchive(file, out(), ROOMY)).rejects.toThrow('The archive is damaged')
    writeFileSync(file, good.subarray(0, 40))
    await expect(unpackArchive(file, out(), ROOMY)).rejects.toThrow('The archive is damaged')
    const locked = Buffer.from(good)
    locked[locked.indexOf(Buffer.from('504b0102', 'hex')) + 8] |= 1
    writeFileSync(file, locked)
    await expect(unpackArchive(file, out(), ROOMY)).rejects.toThrow('The archive needs a password')
    writeFileSync(file, good)
    await expect(unpackArchive(file, out(), 10)).rejects.toThrow('too little room')
    const rar = path.join(dir, 'a.rar')
    writeFileSync(rar, rar5({ 'one.txt': strToU8('x'.repeat(3000)), 'two.txt': strToU8('y'.repeat(3000)) }).subarray(0, 4000))
    await expect(unpackArchive(rar, out(), ROOMY)).rejects.toThrow()
  })

  it('knows the parts of a split archive', () => {
    expect(['B.part1.rar', 'B.part01.rar', 'B.rar', 'B.part2.rar', 'B.part10.rar', 'B.part002.rar'].map(laterPart)).toEqual([false, false, false, true, true, true])
  })
})

describe('shrinking comic pages', () => {
  it('scales tall pages down, and leaves strips, turned photos and other files as they are', async () => {
    const dir = tempDir('shrink')
    const photo = turned(await page(300, 400, 'jpeg'))
    const source = path.join(dir, 'a.cbz')
    writeFileSync(source, zipSync({ '1.png': await page(800, 1200), '2.png': await page(200, 1000), '3.jpg': photo, '4.png': strToU8('not a picture'), 'ComicInfo.xml': strToU8('<ComicInfo/>') }))
    const out = path.join(dir, 'b.cbz')
    expect(await shrinkCbz(source, out, 600, 60)).toEqual({ pages: 4, changed: 2 })
    const made = unzipSync(readFileSync(out))
    expect(Object.keys(made).sort()).toEqual(['1.webp', '2.webp', '3.jpg', '4.png', 'ComicInfo.xml'])
    const sizes = await Promise.all(['1.webp', '2.webp'].map(async (n) => loadImage(Buffer.from(made[n])).then((i) => [i.width, i.height])))
    expect(sizes).toEqual([[400, 600], [200, 1000]])
    expect(Buffer.from(made['3.jpg']).equals(Buffer.from(photo))).toBe(true)
    // A second time there is nothing left to gain.
    expect((await shrinkCbz(out, path.join(dir, 'c.cbz'), 600, 95)).changed).toBe(0)
    expect(existsSync(path.join(dir, 'c.cbz'))).toBe(false)
  })
})

describe('who does the work', () => {
  const on = { ...defaults(), enabled: true, actions: { 'ebook-epub': { flowUid: 'x' }, unpack: { flowUid: 'x' } } }
  it('is Biblionox, unless Noctiflux has a flow for it or is the only one that can', () => {
    expect(workerFor(defaults(), 'comic-cbz', 'a.cbr')).toBe('own')
    expect(workerFor(defaults(), 'ebook-epub', 'a.pdf')).toBeNull()
    expect(workerFor(defaults(), 'transcript', 'a.mp3')).toBeNull()
    expect(workerFor(on, 'ebook-epub', 'a.mobi')).toBe('noctiflux')
    expect(workerFor({ ...on, enabled: false }, 'ebook-epub', 'a.mobi')).toBe('own')
    const ours = { ...on, actions: { 'ebook-epub': { by: 'own' as const, flowUid: 'x' } } }
    expect(workerFor(ours, 'ebook-epub', 'a.mobi')).toBe('own')
    expect(workerFor(ours, 'ebook-epub', 'a.pdf')).toBe('noctiflux')
    // Uploading can't unpack into the inbox.
    expect(workerFor({ ...on, transport: 'upload' }, 'unpack', 'a.zip')).toBe('own')
  })

  it('follows the inbox rules', () => {
    const rules = { ...defaults(), inbox: { unpack: true, comics: false, ebooks: true } }
    expect(['a.zip', 'a.part1.rar', 'a.part2.rar', 'a.cbr', 'a.mobi', 'a.epub'].map((f) => inboxActionFor(rules, f))).toEqual(['unpack', 'unpack', null, null, 'ebook-epub', null])
  })
})

it('stops a long piece of work at once', async () => {
  const stop = new AbortController()
  const going = offloadAlone('library/unpack', 'unpackArchive', [fixture, path.join(tempDir('stop'), 'out'), ROOMY], stop.signal)
  stop.abort()
  await expect(going).rejects.toThrow('Stopped')
})

describe('work on files without Noctiflux', () => {
  let sequelize: Awaited<ReturnType<typeof freshDatabase>>
  let app: ReturnType<typeof createApp>
  let queue: JobQueue
  let admin: Record<string, string>
  let member: Record<string, string>
  let guest: Record<string, string>
  let libraryId = ''
  const books = tempDir('file-work')

  async function comic(name: string, write: (file: string) => void | Promise<void>) {
    const folder = path.join(books, path.parse(name).name)
    mkdirSync(folder)
    const file = path.join(folder, name)
    await write(file)
    const work = (await addWork(sequelize, { title: name, editions: [{ format: 'comic', holdings: [{ kind: 'local', libraryId, folder, files: [{ path: file, size: statSync(file).size }] }] }] })) as Work
    const holding = await Holding.findOne({ include: [{ model: Edition, as: 'edition', where: { workId: work.get('id') } }] })
    const row = await File.findOne({ where: { holdingId: holding!.get('id') } })
    return { folder, file, id: row!.get('id') as string, holdingId: holding!.get('id') as string }
  }

  beforeAll(async () => {
    sequelize = await freshDatabase()
    queue = new JobQueue({ pollMs: 20 })
    defineNoctifluxJobs(queue, sequelize)
    defineInboxJobs(queue, undefined, () => [])
    app = createApp(sequelize, { queue })
    libraryId = (await Library.create({ name: 'Comics', type: 'comics', folders: [books] })).get('id') as string
    admin = (await userWithToken('admin', 'admin')).auth
    member = (await userWithToken('member', 'user')).auth
    guest = (await userWithToken('guest', 'guest')).auth
  })
  afterAll(() => sequelize.close())

  it('turns a CB7 into a CBZ for good, and keeps the old file', async () => {
    const c = await comic('Tides.cb7', (f) => copyFileSync(fixture, f))
    const offer = await request(app).get(`/api/v2/noctiflux/holdings/${c.holdingId}`).set(member).expect(200)
    expect(offer.body).toMatchObject({ custom: false, files: [{ actions: ['comic-cbz', 'comic-shrink'] }] })
    await request(app).post('/api/v2/noctiflux/runs').set(guest).send({ action: 'comic-cbz', fileId: c.id }).expect(403)
    const res = await request(app).post('/api/v2/noctiflux/runs').set(member).send({ action: 'comic-cbz', fileId: c.id }).expect(202)
    expect(res.body.run.kind).toBe('own')
    await queue.drain()
    const run = await NoctifluxRun.findByPk(res.body.run.id)
    expect(run!.get('error')).toBeNull()
    expect(run!.get('status')).toBe('done')
    const cbz = path.join(c.folder, 'Tides.cbz')
    expect((await File.findByPk(c.id))!.get('path')).toBe(cbz)
    expect(Object.keys(unzipSync(readFileSync(cbz)))).toHaveLength(4)
    expect(listed(c.folder).filter((f) => f.endsWith('.cb7'))).toHaveLength(1)
    expect(readdirSync(process.env.NOCTIFLUX_STAGING_DIR!)).toEqual([])
  })

  it('leaves a book as it was when its file is damaged', async () => {
    const c = await comic('Broken.cbr', (f) => writeFileSync(f, rar5({ '1.png': png(1, 2, 3), '2.png': png(3, 2, 1, 60, 60) }).subarray(0, 250)))
    const res = await request(app).post('/api/v2/noctiflux/runs').set(member).send({ action: 'comic-cbz', fileId: c.id }).expect(202)
    await queue.drain()
    expect((await NoctifluxRun.findByPk(res.body.run.id))!.get('status')).toBe('failed')
    expect(listed(c.folder)).toEqual(['Broken.cbr'])
  })

  it('shrinks the pages of a whole library, and says when there was nothing to gain', async () => {
    const big = await page(800, 1200)
    const c = await comic('Big.cbz', (f) => writeFileSync(f, zipSync({ '1.png': [big, { level: 0 }] })))
    const tiny = await comic('Tiny.cbt', (f) => writeFileSync(f, tar({ '1.png': png(1, 2, 3, 1, 1) })))
    await request(app).put('/api/v2/noctiflux/settings').set(admin).send({ comicMaxHeight: 600, comicQuality: 60 }).expect(200)
    await request(app).post('/api/v2/noctiflux/runs').set(member).send({ action: 'comic-shrink', fileId: tiny.id }).expect(202)
    await request(app).post('/api/v2/noctiflux/bulk').set(admin).send({ action: 'comic-shrink', libraryId }).expect(202)
    await queue.drain()
    expect(statSync(c.file).size).toBeLessThan(big.length)
    expect(Object.keys(unzipSync(readFileSync(c.file)))).toEqual(['1.webp'])
    const run = await NoctifluxRun.findOne({ where: { fileId: tiny.id } })
    expect(run!.get('status')).toBe('done')
    expect(run!.get('summary')).toMatch(/nothing was changed/)
    expect(listed(tiny.folder)).toEqual(['Tiny.cbt'])
  })

  it('unpacks what lands in the inbox, and makes a comic of loose pages', async () => {
    const inbox = tempDir('file-work-inbox')
    await Setting.upsert({ key: INBOX_SETTING, value: inbox })
    writeFileSync(path.join(inbox, 'Pack.zip'), zip({ 'Author - One.epub': strToU8('one'), 'more/Author - Two.epub': strToU8('two') }))
    mkdirSync(path.join(inbox, 'Pack'))
    writeFileSync(path.join(inbox, 'Pages.rar'), rar5({ '1.png': png(1, 2, 3), '2.png': png(4, 5, 6), '3.png': png(7, 8, 9) }))
    writeFileSync(path.join(inbox, 'Bad.zip'), 'not a zip')
    const scan = async () => {
      await queue.enqueue(INBOX_SCAN_JOB, {})
      await queue.drain()
    }
    // Off until an admin turns it on.
    await scan()
    expect(existsSync(path.join(inbox, 'Pack.zip'))).toBe(true)
    await request(app).put('/api/v2/noctiflux/settings').set(admin).send({ inbox: { unpack: true } }).expect(200)
    await scan()
    const items = (await InboxItem.findAll()).map((i) => path.relative(inbox, i.get('path') as string).split(path.sep).join('/')).sort()
    // A folder that was there already is left alone.
    expect(items).toEqual(['Pack (2)/Author - One.epub', 'Pack (2)/more/Author - Two.epub', 'Pages.cbz'])
    expect(readdirSync(inbox).sort()).toEqual(['.biblionox-originals', 'Bad.zip', 'Pack', 'Pack (2)', 'Pages.cbz'])
    const runs = await NoctifluxRun.count({ where: { fileId: null } })
    await scan()
    expect(await NoctifluxRun.count({ where: { fileId: null } })).toBe(runs)
  })
})
