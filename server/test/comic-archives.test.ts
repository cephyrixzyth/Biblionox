import { existsSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { strToU8, unzipSync } from 'fflate'
import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { keepEntry } from '../src/comics/archive-entries.js'
import { archivePageCount, cbzCacheDir, pruneCbzCache, readableCbz } from '../src/comics/archive.js'
import { addWork } from '../src/library/catalog.js'
import { Library } from '../src/model/index.js'
import { png, rar4, rar5, tar, zip, type Entries } from './helpers/archives.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const dir = tempDir('comic-archives')
process.env.CACHE_DIR = tempDir('comic-cache')

const PAGES: Entries = {
  'Issue 1/page 10.png': png(0, 0, 255),
  'Issue 1/page 2.png': png(0, 255, 0),
  'Issue 1/page 1.png': png(255, 0, 0),
  'ComicInfo.xml': strToU8('<ComicInfo><Series>Tides</Series></ComicInfo>'),
  'Issue 1/Thumbs.db': strToU8('junk'),
  '__MACOSX/Issue 1/._page 1.png': strToU8('x')
}

function write(name: string, data: Uint8Array) {
  const p = path.join(dir, name)
  writeFileSync(p, data)
  return p
}

const names = (cbz: string) => Object.keys(unzipSync(readFileSync(cbz))).sort()

describe('which archive entries a converted comic keeps', () => {
  it('keeps images and a top-level ComicInfo.xml, drops the rest', () => {
    expect(keepEntry('p1.jpg')).toEqual({ name: 'p1.jpg', kind: 'page' })
    expect(keepEntry('Vol 1\\p2.WEBP')).toEqual({ name: 'Vol 1/p2.WEBP', kind: 'page' })
    expect(keepEntry('/abs/p3.png')).toEqual({ name: 'abs/p3.png', kind: 'page' })
    expect(keepEntry('comicinfo.XML')).toEqual({ name: 'ComicInfo.xml', kind: 'info' })
    expect(keepEntry('extras/ComicInfo.xml')).toBeNull()
    expect(keepEntry('__MACOSX/._p1.jpg')).toBeNull()
    expect(keepEntry('.hidden/p1.jpg')).toBeNull()
    expect(keepEntry('../escape.jpg')).toBeNull()
    expect(keepEntry('Thumbs.db')).toBeNull()
    expect(keepEntry('notes.txt')).toBeNull()
  })
})

describe('repacking comic archives as CBZ', () => {
  const expected = ['ComicInfo.xml', 'Issue 1/page 1.png', 'Issue 1/page 10.png', 'Issue 1/page 2.png']

  it.each([
    ['RAR 5', 'rar5.cbr', () => rar5(PAGES)],
    ['RAR 4', 'rar4.cbr', () => rar4(PAGES)],
    ['tar', 'pages.cbt', () => tar(PAGES)]
  ])('reads a %s archive', async (_label, name, make) => {
    const cbz = await readableCbz(write(name, make()))
    expect(names(cbz)).toEqual(expected)
    const pages = unzipSync(readFileSync(cbz))
    expect(Buffer.from(pages['Issue 1/page 2.png']).equals(Buffer.from(PAGES['Issue 1/page 2.png']))).toBe(true)
  })

  it('reads a compressed 7z archive', async () => {
    const cbz = await readableCbz(path.join(here, 'fixtures', 'pages.cb7'))
    expect(names(cbz)).toEqual(['ComicInfo.xml', 'Pages/page 1.png', 'Pages/page 10.png', 'Pages/page 2.png'])
    expect(Buffer.from(unzipSync(readFileSync(cbz))['ComicInfo.xml']).toString()).toContain('<Number>3</Number>')
  })

  it('converts once, and again when the file changes', async () => {
    const source = write('again.cbr', rar5(PAGES))
    const [a, b] = await Promise.all([readableCbz(source), readableCbz(source)])
    expect(a).toBe(b)
    const made = statSync(a).ino
    expect(statSync(await readableCbz(source)).ino).toBe(made)
    writeFileSync(source, rar5({ 'p1.png': png(1, 2, 3) }))
    utimesSync(source, new Date(), new Date(Date.now() + 5000))
    const fresh = await readableCbz(source)
    expect(fresh).not.toBe(a)
    expect(names(fresh)).toEqual(['p1.png'])
  })

  it('refuses archives without pages, and files that are not archives', async () => {
    await expect(readableCbz(write('empty.cbr', rar5({ 'notes.txt': strToU8('hello') })))).rejects.toThrow(/no page images/)
    await expect(readableCbz(write('broken.cb7', strToU8('not an archive at all')))).rejects.toThrow(/could not be read/)
    expect(await archivePageCount(path.join(dir, 'broken.cb7'))).toBeNull()
    expect(await archivePageCount(write('count.cbr', rar4(PAGES)))).toBe(3)
  })

  it('trims the cache, least recently read first', async () => {
    const a = await readableCbz(write('trim-a.cbr', rar5({ 'a.png': png(9, 9, 9, 64, 64) })))
    const b = await readableCbz(write('trim-b.cbr', rar5({ 'b.png': png(8, 8, 8, 64, 64) })))
    const old = new Date(Date.now() - 60_000)
    utimesSync(a, old, old)
    const total = readdirSync(cbzCacheDir()).reduce((n, f) => n + statSync(path.join(cbzCacheDir(), f)).size, 0)
    pruneCbzCache(undefined, total - 1)
    expect(existsSync(a)).toBe(false)
    expect(existsSync(b)).toBe(true)
  })
})

describe('reading a CBR through the API', () => {
  let sequelize: Sequelize
  let auth: Record<string, string>

  beforeAll(async () => {
    sequelize = await freshDatabase()
    auth = (await userWithToken('comic-reader', 'user')).auth
    const lib = await Library.create({ name: 'Comics', type: 'comics', folders: [dir] })
    const holding = (files: string[]) => [{ kind: 'local' as const, libraryId: lib.get('id') as string, files: files.map((p) => ({ path: p })) }]
    await addWork(sequelize, { title: 'Tides', editions: [{ format: 'comic', holdings: holding([write('tides.cbr', rar4(PAGES))]) }] })
    await addWork(sequelize, { title: 'Plain', editions: [{ format: 'comic', holdings: holding([write('plain.cbz', zip({ 'p.png': png(1, 1, 1) }))]) }] })
    await addWork(sequelize, { title: 'Lost', editions: [{ format: 'comic', holdings: holding([path.join(dir, 'gone.cbr')]) }] })
  })
  afterAll(() => sequelize.close())

  async function fileOf(title: string) {
    const list = await request(createApp(sequelize)).get(`/api/v2/works?q=${title}`).set(auth)
    const work = (await request(createApp(sequelize)).get(`/api/v2/works/${list.body.works[0].id}`).set(auth)).body
    return work.editions[0].holdings[0].files[0]
  }

  it('offers a CBZ to read for CBR files only', async () => {
    const cbr = await fileOf('Tides')
    expect(cbr).toMatchObject({ format: 'cbr', mime: 'application/vnd.comicbook-rar', readUrl: `/api/v2/files/${cbr.id}/cbz` })
    expect((await fileOf('Plain')).readUrl).toBeUndefined()
  })

  it('serves the repacked pages', async () => {
    const app = createApp(sequelize)
    const cbr = await fileOf('Tides')
    const res = await request(app).get(cbr.readUrl).set(auth).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = []
      r.on('data', (c: Buffer) => chunks.push(c))
      r.on('end', () => cb(null, Buffer.concat(chunks)))
    })
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toBe('application/vnd.comicbook+zip')
    expect(Object.keys(unzipSync(new Uint8Array(res.body as Buffer))).filter((n) => n.endsWith('.png'))).toHaveLength(3)
    expect((await request(app).get(cbr.readUrl)).status).toBe(401)
    const plain = await fileOf('Plain')
    expect((await request(app).get(`/api/v2/files/${plain.id}/cbz`).set(auth)).status).toBe(400)
    const lost = await fileOf('Lost')
    expect((await request(app).get(lost.readUrl).set(auth)).status).toBe(404)
  })
})
