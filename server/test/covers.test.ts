import { spawnSync } from 'node:child_process'
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { strToU8, zipSync } from 'fflate'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { tool } from '../src/acquisition/media.js'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { setOverride } from '../src/library/metadata.js'
import { Library, Work } from '../src/model/index.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'
import { png, rar4 } from './helpers/archives.js'
import { makeEpub } from './helpers/epub.js'
import { makeMobi } from './helpers/mobi.js'
import { makePdf } from './helpers/pdf.js'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const JPEG_START = Buffer.from([0xff, 0xd8, 0xff])

let sequelize: Awaited<ReturnType<typeof freshDatabase>>
let app: ReturnType<typeof createApp>
let auth: Record<string, string>
const ids: Record<string, string> = {}
const root = tempDir('covers')
process.env.CACHE_DIR = tempDir('covers-cache')
process.env.COVERS_DIR = tempDir('covers-chosen')

async function book(name: string, files: string[], libraryId: string) {
  await addWork(sequelize, { title: name, editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId, files: files.map((p) => ({ path: p })) }] }] })
  ids[name] = (await Work.findOne({ where: { title: name } }))!.get('id') as string
}

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize)
  auth = (await userWithToken('reader')).auth
  const libraryId = (await Library.create({ name: 'Books', type: 'books', folders: [root] })).get('id') as string

  // A folder with an EPUB and a cover picture beside it: the picture wins.
  const a = path.join(root, 'Ada', 'Beside')
  mkdirSync(a, { recursive: true })
  writeFileSync(path.join(a, 'beside.epub'), makeEpub('Beside'))
  writeFileSync(path.join(a, 'Cover.JPG'), Buffer.concat([JPEG_START, Buffer.from('side picture')]))
  await book('Beside', [path.join(a, 'beside.epub')], libraryId)

  // An EPUB alone in its folder: the picture inside it.
  const b = path.join(root, 'Ada', 'Inside')
  mkdirSync(b, { recursive: true })
  writeFileSync(path.join(b, 'inside.epub'), makeEpub('Inside'))
  await book('Inside', [path.join(b, 'inside.epub')], libraryId)

  // Two books sharing a folder with one stray picture: it belongs to neither.
  const c = path.join(root, 'Loose')
  mkdirSync(c, { recursive: true })
  writeFileSync(path.join(c, 'one.pdf'), 'pdf')
  writeFileSync(path.join(c, 'two.pdf'), 'pdf')
  writeFileSync(path.join(c, 'art.png'), PNG)
  writeFileSync(path.join(c, 'two.png'), PNG)
  await book('One', [path.join(c, 'one.pdf')], libraryId)
  // ...but a picture named like a book's file is that book's.
  await book('Two', [path.join(c, 'two.pdf')], libraryId)

  // A comic: its first page, in reading order.
  const d = path.join(root, 'Comics')
  mkdirSync(d, { recursive: true })
  writeFileSync(path.join(d, 'issue.cbz'), zipSync({ 'p10.png': strToU8('tenth'), 'p2.png': PNG, '__MACOSX/._p1.png': strToU8('junk') }))
  await book('Issue', [path.join(d, 'issue.cbz')], libraryId)
})
afterAll(() => sequelize.close())

const cover = (name: string, extra = '') => request(app).get(`/api/v2/works/${ids[name]}/cover${extra}`).set(auth)

describe('book covers', () => {
  it('lists every book with the address of its cover', async () => {
    const res = await request(app).get('/api/v2/works').set(auth)
    for (const w of res.body.works) expect(w.coverUrl).toMatch(new RegExp(`^/api/v2/works/${w.id}/cover\\?v=`))
  })

  it('takes the picture beside the files before the one inside', async () => {
    const res = await cover('Beside')
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toBe('image/jpeg')
    expect(Buffer.from(res.body).subarray(3).toString()).toBe('side picture')
    expect(res.headers['cache-control']).toContain('private')
  })

  it("finds the EPUB's own cover", async () => {
    const res = await cover('Inside')
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toBe('image/png')
    expect(Buffer.compare(Buffer.from(res.body), PNG)).toBe(0)
  })

  it("doesn't take a stray picture from a folder shared by several books", async () => {
    expect((await cover('One')).status).toBe(404)
    // Asked again, the answer comes from the cache and is the same.
    expect((await cover('One')).status).toBe(404)
    expect((await cover('Two')).status).toBe(200)
  })

  it('shows the first page of a comic', async () => {
    const res = await cover('Issue')
    expect(res.status).toBe(200)
    expect(Buffer.compare(Buffer.from(res.body), PNG)).toBe(0)
  })

  it('shows the first page of a CBR, the cover inside a Kindle file and the first page of a PDF', async () => {
    const dir = path.join(root, 'Others')
    mkdirSync(dir, { recursive: true })
    const libraryId = (await Library.findOne())!.get('id') as string
    const first = png(200, 30, 30)
    writeFileSync(path.join(dir, 'packed.cbr'), rar4({ 'p10.png': png(0, 0, 0), 'p2.png': first }))
    await book('Packed', [path.join(dir, 'packed.cbr')], libraryId)
    const packed = await cover('Packed')
    expect(packed.status).toBe(200)
    expect(Buffer.compare(Buffer.from(packed.body), Buffer.from(first))).toBe(0)

    const index = Buffer.alloc(4)
    index.writeUInt32BE(1)
    writeFileSync(path.join(dir, 'kindle.mobi'), makeMobi({ name: 'Kindle', extra: [[201, index]], images: [png(0, 0, 0), first] }))
    await book('Kindle', [path.join(dir, 'kindle.mobi')], libraryId)
    expect(Buffer.compare(Buffer.from((await cover('Kindle')).body), Buffer.from(first))).toBe(0)

    writeFileSync(path.join(dir, 'paper.pdf'), makePdf(['The first page', 'The second']))
    await book('Paper', [path.join(dir, 'paper.pdf')], libraryId)
    const paper = await cover('Paper')
    expect(paper.status).toBe(200)
    expect(paper.headers['content-type']).toBe('image/jpeg')
    // As wide as the largest size the apps ask for, in the page's own shape, and not blank.
    const { loadImage, createCanvas } = await import('@napi-rs/canvas')
    const image = await loadImage(Buffer.from(paper.body))
    expect([image.width, image.height]).toEqual([960, 1280])
    const ctx = createCanvas(960, 1280).getContext('2d')
    ctx.drawImage(image, 0, 0)
    const pixels = ctx.getImageData(0, 0, 960, 120).data
    expect(Math.min(...pixels.filter((_, i) => i % 4 === 0))).toBeLessThan(100)
  })

  it('loads with the token in the address, as an <img> does, and not without one', async () => {
    const token = auth.Authorization.replace('Bearer ', '')
    expect((await request(app).get(`/api/v2/works/${ids.Inside}/cover?token=${token}`)).status).toBe(200)
    expect((await request(app).get(`/api/v2/works/${ids.Inside}/cover`)).status).toBe(401)
    expect((await request(app).get('/api/v2/works/not-an-id/cover').set(auth)).status).toBe(404)
  })

  it('looks again when a picture is added later', async () => {
    const dir = path.join(root, 'Ada', 'Inside')
    writeFileSync(path.join(dir, 'folder.jpg'), Buffer.concat([JPEG_START, Buffer.from('added later')]))
    // Folder times can be coarse; make sure the change is seen.
    const later = new Date(Date.now() + 5000)
    utimesSync(dir, later, later)
    const res = await cover('Inside')
    expect(res.headers['content-type']).toBe('image/jpeg')
  })

  it('makes smaller copies for the grids when ffmpeg is there', async () => {
    if (!tool('ffmpeg')) return
    const dir = path.join(root, 'Big')
    mkdirSync(dir, { recursive: true })
    const big = path.join(dir, 'cover.jpg')
    expect(spawnSync(tool('ffmpeg')!, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=1200x1800', '-frames:v', '1', big]).status).toBe(0)
    writeFileSync(path.join(dir, 'big.epub'), makeEpub('Big', undefined, false))
    await book('Big', [path.join(dir, 'big.epub')], (await Library.findOne())!.get('id') as string)
    const full = await cover('Big')
    const small = await cover('Big', '?w=240')
    expect(small.status).toBe(200)
    expect(small.headers['content-type']).toBe('image/jpeg')
    expect(small.body.length).toBeLessThan(full.body.length)
  })

  it('takes the cover art inside an audiobook', async () => {
    const ff = tool('ffmpeg')
    if (!ff) return
    const dir = path.join(root, 'Heard')
    mkdirSync(dir, { recursive: true })
    const art = path.join(dir, '.art.png')
    const mp3 = path.join(dir, 'heard.mp3')
    expect(spawnSync(ff, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=300x300', '-frames:v', '1', art]).status).toBe(0)
    expect(spawnSync(ff, ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=22050:cl=mono', '-i', art, '-t', '1', '-map', '0:a', '-map', '1:v', '-c:a', 'libmp3lame', '-c:v', 'png', '-disposition:v', 'attached_pic', mp3]).status).toBe(0)
    await addWork(sequelize, { title: 'Heard', editions: [{ format: 'audiobook', holdings: [{ kind: 'local', libraryId: (await Library.findOne())!.get('id') as string, files: [{ path: mp3, trackIndex: 1 }] }] }] })
    ids.Heard = (await Work.findOne({ where: { title: 'Heard' } }))!.get('id') as string
    const res = await cover('Heard')
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toBe('image/jpeg')
  })

  it("uses a cover the person chose before anything in the files", async () => {
    // A cover address that can't be fetched falls back to what the files have.
    await setOverride('work', ids.Inside, 'coverUrl', 'http://127.0.0.1:9/none.jpg')
    const res = await cover('Inside')
    expect(res.status).toBe(200)
  })

  it('keeps the change time to the millisecond, so a new cover always gets a new address', async () => {
    const at = new Date('2026-01-02T03:04:05.678Z')
    vi.useFakeTimers({ toFake: ['Date'], now: at })
    try {
      await Work.update({ missingChecks: 0 }, { where: { id: ids.Issue } })
    } finally {
      vi.useRealTimers()
    }
    expect(((await Work.findByPk(ids.Issue))!.get('updatedAt') as Date).getTime()).toBe(at.getTime())
  })

  it('lets an admin upload a cover, and go back to the one found in the files', async () => {
    const before = (await request(app).get(`/api/v2/works/${ids.Issue}`).set(auth)).body.coverUrl
    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(20, 7)])
    const up = await request(app).put(`/api/v2/works/${ids.Issue}/cover`).set(auth).set('Content-Type', 'image/webp').send(webp)
    expect(up.status).toBe(200)
    const after = (await request(app).get(`/api/v2/works/${ids.Issue}`).set(auth)).body.coverUrl
    expect(after).not.toBe(before)
    const shown = await cover('Issue')
    expect(shown.headers['content-type']).toBe('image/webp')
    // Something that only claims to be a picture is refused.
    expect((await request(app).put(`/api/v2/works/${ids.Issue}/cover`).set(auth).set('Content-Type', 'image/png').send(Buffer.from('not really a picture at all'))).status).toBe(400)
    // Back to automatic: the comic's first page again, and the uploaded file is gone.
    expect((await request(app).delete(`/api/v2/works/${ids.Issue}/cover`).set(auth)).status).toBe(204)
    expect(Buffer.compare(Buffer.from((await cover('Issue')).body), PNG)).toBe(0)
    const { readdirSync } = await import('node:fs')
    expect(readdirSync(process.env.COVERS_DIR!)).toEqual([])
  })

  it('takes a web address as the cover, and only from admins', async () => {
    expect((await request(app).put(`/api/v2/works/${ids.One}/cover`).set(auth).send({ url: 'ftp://example.invalid/x.jpg' })).status).toBe(400)
    expect((await request(app).put(`/api/v2/works/${ids.One}/cover`).set(auth).send({ url: 'https://example.invalid/x.jpg' })).status).toBe(200)
    const reader = await userWithToken('plain', 'user')
    expect((await request(app).put(`/api/v2/works/${ids.One}/cover`).set(reader.auth).send({ url: 'https://example.invalid/y.jpg' })).status).toBe(403)
    expect((await request(app).delete(`/api/v2/works/${ids.One}/cover`).set(reader.auth)).status).toBe(403)
  })

  it('offers every cover the files and matched sources have, and keeps the one picked', async () => {
    const { recordSource } = await import('../src/library/metadata.js')
    const dir = path.join(root, 'Choices')
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'choices.epub'), makeEpub('Choices'))
    writeFileSync(path.join(dir, 'choices.pdf'), makePdf(['Drawn page']))
    writeFileSync(path.join(dir, 'plain.epub'), makeEpub('Plain', undefined, false))
    writeFileSync(path.join(dir, 'choices.jpg'), Buffer.concat([JPEG_START, Buffer.from('beside it, a picture')]))
    await book('Choices', [path.join(dir, 'choices.epub'), path.join(dir, 'choices.pdf')], (await Library.findOne())!.get('id') as string)
    const id = ids.Choices
    await recordSource('work', id, 'provider:builtin.open-library', 'coverUrl', 'https://example.invalid/c.jpg')
    const list = await request(app).get(`/api/v2/works/${id}/covers`).set(auth)
    expect(list.status).toBe(200)
    const own = (choice: string) => `/api/v2/works/${id}/covers/${encodeURIComponent(choice)}`
    expect(list.body.covers).toEqual([
      { id: 'beside', from: 'choices.jpg', url: own('beside') },
      { id: 'file:0', from: 'choices.epub', url: own('file:0') },
      { id: 'file:1', from: 'choices.pdf', url: own('file:1') },
      { id: 'provider:builtin.open-library', from: 'builtin.open-library', url: 'https://example.invalid/c.jpg' }
    ])
    // Automatic takes the one beside the files; picking the EPUB's own replaces it.
    expect((await cover('Choices')).headers['content-type']).toBe('image/jpeg')
    const shown = await request(app).get(own('file:0')).set(auth)
    expect(Buffer.compare(Buffer.from(shown.body), PNG)).toBe(0)
    expect((await request(app).put(`/api/v2/works/${id}/cover`).set(auth).send({ choice: 'file:0' })).status).toBe(200)
    expect(Buffer.compare(Buffer.from((await cover('Choices')).body), PNG)).toBe(0)
    expect((await request(app).put(`/api/v2/works/${id}/cover`).set(auth).send({ choice: 'file:9' })).status).toBe(400)
    expect((await request(app).get(own('../../etc'))).status).toBe(401)
    expect((await request(app).get(own('../../etc')).set(auth)).status).toBe(404)
    const reader = await userWithToken('choosy', 'user')
    expect((await request(app).get(`/api/v2/works/${id}/covers`).set(reader.auth)).status).toBe(403)
  })
})
