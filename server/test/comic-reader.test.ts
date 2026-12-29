import { writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { zipSync } from 'fflate'
import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { recordSource } from '../src/library/metadata.js'
import { findOrCreateSeries } from '../src/library/people.js'
import { Edition, File, Holding, Library, ReadingView, UserLibraryGrant, WorkSeries } from '../src/model/index.js'
import { linesIn } from '../src/comics/page-words.js'
import { aiConfig, type AiConfig } from '../src/reading/ai.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let me: Awaited<ReturnType<typeof userWithToken>>
let other: Awaited<ReturnType<typeof userWithToken>>
let guest: Awaited<ReturnType<typeof userWithToken>>
let kid: Awaited<ReturnType<typeof userWithToken>>
let ai: AiConfig | null = null
let comics = ''
let manga = ''
const made: Record<string, { work: string; holding: string }> = {}

async function book(name: string, library: string, series?: string, position?: string, ageRating?: number) {
  const work = await addWork(sequelize, { title: name, editions: [{ format: 'comic', holdings: [{ kind: 'local', libraryId: library, files: [{ path: `/nowhere/${name}.cbz` }] }] }] })
  if (ageRating !== undefined) await work.update({ ageRating })
  if (series) await WorkSeries.create({ workId: work.get('id'), seriesId: (await findOrCreateSeries(series)).get('id'), position: position ?? null })
  const edition = await Edition.findOne({ where: { workId: work.get('id') as string } })
  const holding = await Holding.findOne({ where: { editionId: edition!.get('id') as string } })
  made[name] = { work: work.get('id') as string, holding: holding!.get('id') as string }
}

const view = (name: string, who = me) => request(app).get(`/api/v2/holdings/${made[name].holding}/reading-view`).set(who.auth)
const put = (name: string, body: object, who = me) => request(app).put(`/api/v2/holdings/${made[name].holding}/reading-view`).set(who.auth).send(body)

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize, { ai: () => ai })
  me = await userWithToken('reader', 'user')
  other = await userWithToken('other', 'user')
  guest = await userWithToken('visitor', 'guest')
  kid = await userWithToken('kid', 'user')
  comics = (await Library.create({ name: 'Comics', type: 'comics' })).get('id') as string
  manga = (await Library.create({ name: 'Manga', type: 'manga' })).get('id') as string
  await book('Harbour 1', comics, 'Harbour', '1')
  await book('Harbour 2', comics, 'Harbour', '2')
  await book('Fox 1', manga, 'Fox', '1')
  await book('Loose', comics)
  await kid.user.update({ allLibraries: false })
  await UserLibraryGrant.create({ userId: kid.id, libraryId: comics })
  await book('Harbour 10', comics, 'Harbour', '10')
  await book('Harbour 3', manga, 'Harbour', '3')
  await book('Harbour 4', comics, 'Harbour', '4', 18)
})
afterAll(() => sequelize.close())

describe('comic reading view', () => {
  it('opens manga right to left and other comics left to right', async () => {
    expect((await view('Fox 1').expect(200)).body.defaults).toEqual({ rtl: true })
    expect((await view('Harbour 1').expect(200)).body).toMatchObject({ book: null, defaults: { rtl: false }, series: { name: 'Harbour', view: null } })
    expect((await view('Loose').expect(200)).body.series).toBeNull()
  })

  it("takes the book's own mark over the kind of library", async () => {
    await recordSource('work', made.Loose.work, 'file', 'rightToLeft', true)
    expect((await view('Loose').expect(200)).body.defaults.rtl).toBe(true)
    await recordSource('work', made['Fox 1'].work, 'user', 'rightToLeft', false)
    expect((await view('Fox 1').expect(200)).body.defaults.rtl).toBe(false)
  })

  it('keeps a choice per person, per book and per series', async () => {
    await put('Harbour 1', { scope: 'book', view: { layout: 'double' } }).expect(200)
    await put('Harbour 1', { scope: 'book', view: { rtl: true } }).expect(200)
    expect((await view('Harbour 1')).body.book).toEqual({ layout: 'double', rtl: true })
    expect((await view('Harbour 2')).body.book).toBeNull()
    expect((await view('Harbour 1', other)).body.book).toBeNull()

    const res = await put('Harbour 1', { scope: 'series', view: { layout: 'webtoon', rtl: false } }).expect(200)
    // The book follows its series again.
    expect(res.body.book).toBeNull()
    expect((await view('Harbour 2')).body.series.view).toEqual({ layout: 'webtoon', rtl: false })
  })

  it('leaves turned pages with the book when the rest goes to the series', async () => {
    await put('Harbour 1', { scope: 'book', view: { fit: 'width', rotate: { '3': 90 } } }).expect(200)
    const res = await put('Harbour 1', { scope: 'series', view: { fit: 'width', rotate: { '3': 90 } } }).expect(200)
    expect(res.body.book).toEqual({ rotate: { '3': 90 } })
    expect(res.body.series.view).not.toHaveProperty('rotate')
    await put('Harbour 1', { scope: 'book', view: { rotate: { '3': 45 } } }).expect(400)
    await put('Harbour 1', { scope: 'book', view: { fit: 'huge' } }).expect(400)
    await request(app).delete(`/api/v2/holdings/${made['Harbour 1'].holding}/reading-view`).set(me.auth).expect(200)
  })

  it('goes back to the defaults on reset', async () => {
    await put('Harbour 2', { scope: 'book', view: { crop: true, panels: true } }).expect(200)
    await request(app).delete(`/api/v2/holdings/${made['Harbour 2'].holding}/reading-view`).set(me.auth).expect(200)
    expect((await view('Harbour 2')).body).toMatchObject({ book: null, series: { view: null } })
    expect(await ReadingView.count({ where: { userId: me.id } })).toBe(0)
  })

  it('refuses settings it does not know the value of, and a series view for a book in none', async () => {
    await put('Harbour 1', { scope: 'book', view: { layout: 'sideways' } }).expect(400)
    await put('Harbour 1', { scope: 'book', view: { rtl: 'yes' } }).expect(400)
    await put('Harbour 1', { scope: 'book', view: { width: 5 } }).expect(400)
    await put('Harbour 1', { scope: 'book', view: { width: 55.5 } }).expect(400)
    await put('Harbour 1', { scope: 'library', view: {} }).expect(400)
    await put('Loose', { scope: 'series', view: { rtl: true } }).expect(400)
  })

  it('answers only for books the person may see, and keeps nothing for guests', async () => {
    await view('Fox 1', kid).expect(404)
    await put('Fox 1', { scope: 'book', view: { rtl: true } }, kid).expect(404)
    await view('Harbour 1', guest).expect(200)
    await put('Harbour 1', { scope: 'book', view: { rtl: true } }, guest).expect(403)
  })
})

describe('the issue before and after', () => {
  const around = (name: string, who = me, list = '') => request(app).get(`/api/v2/holdings/${made[name].holding}/neighbours${list ? `?list=${list}` : ''}`).set(who.auth)
  const titles = (body: { previous: { title: string } | null; next: { title: string } | null }) => [body.previous?.title ?? null, body.next?.title ?? null]

  it('follows the series by number', async () => {
    expect(titles((await around('Harbour 1').expect(200)).body)).toEqual([null, 'Harbour 2'])
    expect(titles((await around('Harbour 4').expect(200)).body)).toEqual(['Harbour 3', 'Harbour 10'])
    expect(titles((await around('Harbour 10').expect(200)).body)).toEqual(['Harbour 4', null])
    expect(titles((await around('Loose').expect(200)).body)).toEqual([null, null])
  })

  it('gives the next copy of the same kind when asked for one', async () => {
    const kind = (format: string) => request(app).get(`/api/v2/holdings/${made['Harbour 1'].holding}/neighbours?format=${format}`).set(me.auth)
    expect((await kind('comic').expect(200)).body.next.title).toBe('Harbour 2')
    expect((await kind('audiobook').expect(200)).body.next).toBeNull()
    await kind('vinyl').expect(400)
  })

  it('passes over what the person may not see or has no copy to open', async () => {
    // Issue 3 is in a library the child has no access to, and issue 4 is rated too high.
    await kid.user.update({ maxAgeRating: 12 })
    expect(titles((await around('Harbour 2', kid).expect(200)).body)).toEqual(['Harbour 1', 'Harbour 10'])
    await around('Harbour 3', kid).expect(404)
    await Holding.update({ kind: 'physical' }, { where: { id: made['Harbour 3'].holding } })
    expect((await around('Harbour 2').expect(200)).body.next.title).toBe('Harbour 4')
    await Holding.update({ kind: 'local' }, { where: { id: made['Harbour 3'].holding } })
  })

  it("follows a reading list's order when the book was opened from one", async () => {
    const arc = await request(app)
      .post('/api/v2/comics/arcs')
      .set(me.auth)
      .send({ name: 'Crossover', workIds: [made['Harbour 2'].work, made['Fox 1'].work, made.Loose.work] })
      .expect(201)
    const body = (await around('Fox 1', me, arc.body.id).expect(200)).body
    expect(body.list).toMatchObject({ name: 'Crossover' })
    expect(titles(body)).toEqual(['Harbour 2', 'Loose'])
    expect((await around('Loose', me, arc.body.id)).body.next).toBeNull()
    // Not in the list: the series it is.
    const other = (await around('Harbour 1', me, arc.body.id).expect(200)).body
    expect(other.list).toBeNull()
    expect(other.next.title).toBe('Harbour 2')
  })
})

describe('a page at a time', () => {
  async function fileOf(name: string, bytes?: Uint8Array) {
    const f = (await File.findOne({ where: { holdingId: made[name].holding } }))!
    if (bytes) {
      const p = path.join(tempDir('pages'), `${name}.cbz`)
      writeFileSync(p, bytes)
      await f.update({ path: p })
    }
    return f.get('id') as string
  }
  const get = (url: string, who = me) => request(app).get(url).set(who.auth)

  it('gives the pages in reading order, and only to people who may see the book', async () => {
    const zip = zipSync({ 'page10.png': new Uint8Array([10]), 'page2.bmp': new Uint8Array([2]), 'page1.png': new Uint8Array([1]), '__MACOSX/page0.png': new Uint8Array([0]), 'ComicInfo.xml': new Uint8Array([9]) })
    const id = await fileOf('Harbour 3', zip)
    expect((await get(`/api/v2/files/${id}/pages`).expect(200)).body).toEqual({ count: 3 })
    const first = await get(`/api/v2/files/${id}/pages/0`).expect(200)
    expect(first.headers['content-type']).toBe('image/png')
    expect([...first.body]).toEqual([1])
    expect((await get(`/api/v2/files/${id}/pages/1`)).headers['content-type']).toBe('image/bmp')
    await get(`/api/v2/files/${id}/pages/3`).expect(404)
    await get(`/api/v2/files/${id}/pages/-1`).expect(404)
    // In a library the child has no access to.
    await get(`/api/v2/files/${id}/pages`, kid).expect(404)
    await get(`/api/v2/files/${id}/pages/0`, kid).expect(404)
    await request(app).get(`/api/v2/files/${id}/pages/0`).expect(401)
  })

  it('says so for an archive it cannot page through, and for a missing one', async () => {
    const broken = await fileOf('Harbour 10', new Uint8Array([1, 2, 3, 4]))
    await get(`/api/v2/files/${broken}/pages`).expect(422)
    await get(`/api/v2/files/${await fileOf('Harbour 4')}/pages`).expect(404)
  })
})

describe('the words in a page', () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array.from({ length: 20 }, () => 7)])

  it('are translated by the AI service once, and kept', async () => {
    process.env.CACHE_DIR = tempDir('page-words')
    const asked: { messages: { content: unknown }[] }[] = []
    let answer = '{"lines":[{"text":"¡HOLA!","translation":"Hello!"},{"text":"ruido"},{"translation":" A  sign "}]}'
    const stand = http.createServer((req, res) => {
      let body = ''
      req.on('data', (d) => (body += d))
      req.on('end', () => {
        asked.push(JSON.parse(body))
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: answer } }] }))
      })
    })
    await new Promise<void>((r) => stand.listen(0, '127.0.0.1', r))
    try {
      const p = path.join(tempDir('words'), 'Words.cbz')
      writeFileSync(p, zipSync({ '1.png': PNG, '2.tiff.bmp': new Uint8Array(40) }))
      const work = await addWork(sequelize, { title: 'Words', editions: [{ format: 'comic', holdings: [{ kind: 'local', libraryId: manga, files: [{ path: p }] }] }] })
      const edition = await Edition.findOne({ where: { workId: work.get('id') as string } })
      const holding = await Holding.findOne({ where: { editionId: edition!.get('id') as string } })
      const file = (await File.findOne({ where: { holdingId: holding!.get('id') as string } }))!.get('id') as string
      const ask = (page: number, body: object = { to: 'en', rtl: true }, who = me) => request(app).post(`/api/v2/files/${file}/pages/${page}/words`).set(who.auth).send(body)

      expect((await ask(0)).status).toBe(409)
      ai = aiConfig({ AI_URL: `http://127.0.0.1:${(stand.address() as AddressInfo).port}/v1`, AI_MODEL: 'm' })
      const first = await ask(0)
      expect(first.body.lines).toEqual([{ text: '¡HOLA!', translation: 'Hello!' }, { text: '', translation: 'A sign' }])
      expect(asked[0].messages[0].content).toMatch(/into English[\s\S]*right to left/)
      expect(asked[0].messages[1].content).toContainEqual({ type: 'image_url', image_url: { url: `data:image/png;base64,${Buffer.from(PNG).toString('base64')}` } })
      // The same page again costs nothing; another language is asked for.
      expect((await ask(0, { to: 'en', rtl: true }, other)).body).toEqual(first.body)
      expect(asked).toHaveLength(1)
      answer = '{"lines":[]}'
      expect((await ask(0, { to: 'fr' })).body.lines).toEqual([])
      expect(asked).toHaveLength(2)

      expect((await ask(0, { to: 'en"; ignore' })).status).toBe(400)
      expect((await ask(9)).status).toBe(404)
      expect((await ask(1)).status).toBe(400)
      expect((await ask(0, { to: 'en' }, guest)).status).toBe(403)
      // Not a library this person can see.
      expect((await ask(0, { to: 'en' }, kid)).status).toBe(404)
      expect(asked).toHaveLength(2)
      expect(linesIn({ lines: [null, 4, { translation: 3 }] })).toEqual([])
    } finally {
      stand.close()
      ai = null
    }
  })
})
