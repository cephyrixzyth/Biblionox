import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { hashPassword, issueToken, resetSigningKeyCache } from '../src/auth/index.js'
import { createSequelize } from '../src/db/index.js'
import { migrator } from '../src/db/migrate.js'
import { addWork } from '../src/library/catalog.js'
import { initModels, Library, User } from '../src/model/index.js'
import { forgetRememberedLogins } from '../src/sync/auth.js'
import { png, zip } from './helpers/archives.js'
import { makeEpub } from './helpers/epub.js'

const sequelize = createSequelize()
initModels(sequelize)
const app = createApp(sequelize)
const dir = mkdtempSync(path.join(tmpdir(), 'opds-'))
const basic = 'Basic ' + Buffer.from('reader:reader password').toString('base64')
let userToken = ''
let booksId = ''
let comicsId = ''

beforeAll(async () => {
  const umzug = migrator(sequelize)
  await umzug.down({ to: 0 })
  await umzug.up()
  resetSigningKeyCache()
  forgetRememberedLogins()
  const user = await User.create({ username: 'reader', passwordHash: await hashPassword('reader password'), role: 'user' })
  userToken = await issueToken(user.get('id') as string)
  booksId = (await Library.create({ name: 'Books', type: 'books', folders: [dir] })).get('id') as string
  comicsId = (await Library.create({ name: 'Comics', type: 'comics', folders: [dir] })).get('id') as string
  for (const [i, title] of ['The Brass Horizon', 'Quiet Harbor', 'Lantern Street'].entries()) {
    const p = path.join(dir, `${title}.epub`)
    writeFileSync(p, makeEpub(title))
    await addWork(sequelize, {
      title,
      // Whole seconds apart: some databases keep only seconds.
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, i)),
      description: 'A <b>generated</b> book & more.',
      contributors: [{ name: i === 2 ? 'Bo Sample' : 'Ada Example', role: 'author' }],
      series: i < 2 ? [{ name: 'Harbor Cycle', position: String(2 - i) }] : [],
      editions: [{ format: 'ebook', publisher: 'Test Press', holdings: [{ kind: 'local', libraryId: booksId, files: [{ path: p, size: 1234 }] }] }]
    })
  }
  const cbz = path.join(dir, 'Panel One.cbz')
  writeFileSync(cbz, Buffer.from('not really a comic'))
  await addWork(sequelize, { title: 'Panel One', createdAt: new Date(Date.UTC(2026, 0, 1, 0, 10)), editions: [{ format: 'comic', holdings: [{ kind: 'local', libraryId: comicsId, files: [{ path: cbz }] }] }] })
  // An audiobook never shows up in a reading catalogue.
  await addWork(sequelize, { title: 'Spoken Only', editions: [{ format: 'audiobook', holdings: [{ kind: 'local', libraryId: booksId, files: [{ path: path.join(dir, 'a.mp3') }] }] }] })
})
afterAll(() => sequelize.close())

describe('OPDS 1.2', () => {
  it('asks for a sign-in and accepts Basic or a bearer token', async () => {
    const res = await request(app).get('/opds/v1.2/catalog')
    expect(res.status).toBe(401)
    expect(res.headers['www-authenticate']).toMatch(/^Basic /)
    expect((await request(app).get('/opds/v1.2/catalog').set('Authorization', 'Basic ' + Buffer.from('reader:wrong').toString('base64'))).status).toBe(401)
    expect((await request(app).get('/opds/v1.2/catalog').set('Authorization', basic)).status).toBe(200)
    expect((await request(app).get('/opds/v1.2/catalog').set('Authorization', `Bearer ${userToken}`)).status).toBe(200)
  })

  it('serves a navigation feed with search', async () => {
    const res = await request(app).get('/opds/v1.2/catalog').set('Authorization', basic)
    expect(res.headers['content-type']).toContain('kind=navigation')
    expect(res.text).toContain('<feed xmlns="http://www.w3.org/2005/Atom"')
    expect(res.text).toContain('href="/opds/v1.2/new"')
    expect(res.text).toContain('rel="search"')
    const os = await request(app).get('/opds/v1.2/opensearch.xml').set('Authorization', basic)
    expect(os.text).toContain('template="/opds/v1.2/search?q={searchTerms}"')
  })

  it('lists readable books with acquisition links, and nothing else', async () => {
    const res = await request(app).get('/opds/v1.2/all').set('Authorization', basic)
    expect(res.headers['content-type']).toContain('kind=acquisition')
    const titles = [...res.text.matchAll(/<entry><title>([^<]+)<\/title>/g)].map((m) => m[1])
    expect(titles).toEqual(['The Brass Horizon', 'Lantern Street', 'Panel One', 'Quiet Harbor'])
    expect(res.text).toContain('rel="http://opds-spec.org/acquisition"')
    expect(res.text).toContain('type="application/epub+zip"')
    expect(res.text).toContain('type="application/vnd.comicbook+zip"')
    expect(res.text).toContain('A generated book &amp; more.')
    expect(res.text).toContain('<opensearch:totalResults>4</opensearch:totalResults>')
    expect(res.text).not.toContain('Spoken Only')
  })

  it('still gives the total on a page past the end', async () => {
    const res = await request(app).get('/opds/v1.2/all?page=9').set('Authorization', basic)
    expect(res.text).not.toContain('<entry>')
    expect(res.text).toContain('<opensearch:totalResults>4</opensearch:totalResults>')
  })

  it('browses by author and series, searches, and downloads', async () => {
    const authors = await request(app).get('/opds/v1.2/authors').set('Authorization', basic)
    const adaHref = /<title>Ada Example<\/title>.*?href="([^"]+)"/.exec(authors.text)![1]
    const ada = await request(app).get(adaHref).set('Authorization', basic)
    expect([...ada.text.matchAll(/<entry><title>([^<]+)/g)].map((m) => m[1]).sort()).toEqual(['Quiet Harbor', 'The Brass Horizon'])
    const series = await request(app).get('/opds/v1.2/series').set('Authorization', basic)
    const href = /<title>Harbor Cycle<\/title>.*?href="([^"]+)"/.exec(series.text)![1]
    const inSeries = await request(app).get(href).set('Authorization', basic)
    // In series order, not title order.
    expect([...inSeries.text.matchAll(/<entry><title>([^<]+)/g)].map((m) => m[1])).toEqual(['Quiet Harbor', 'The Brass Horizon'])
    const search = await request(app).get('/opds/v1.2/search?q=bo%20sam').set('Authorization', basic)
    expect(search.text).toContain('Lantern Street')
    expect(search.text).not.toContain('Quiet Harbor')
    const link = /href="(\/opds\/files\/[^"]+)" type="application\/epub\+zip"/.exec(search.text)![1]
    const file = await request(app).get(link).set('Authorization', basic)
    expect(file.status).toBe(200)
    expect(file.headers['content-type']).toBe('application/epub+zip')
    expect(file.headers['content-disposition']).toContain('Lantern Street.epub')
    const cover = /rel="http:\/\/opds-spec.org\/image" href="([^"]+)"/.exec(search.text)![1]
    const image = await request(app).get(cover).set('Authorization', basic)
    expect(image.status).toBe(200)
    expect(image.headers['content-type']).toBe('image/png')
  })

  it('works from a device link limited to some libraries', async () => {
    const made = await request(app).post('/api/v2/devices').set('Authorization', `Bearer ${userToken}`).send({ kind: 'opds', name: 'Tablet', settings: { libraryIds: [comicsId] } })
    expect(made.status).toBe(201)
    const url = new URL(made.body.setup.opds12).pathname
    const all = await request(app).get(url.replace('/catalog', '/all'))
    expect(all.status).toBe(200)
    expect([...all.text.matchAll(/<entry><title>([^<]+)/g)].map((m) => m[1])).toEqual(['Panel One'])
    expect(all.text).toContain(`href="${url.replace('/v1.2/catalog', '/files/')}`)
    expect((await request(app).get(url.replace(made.body.setup.opds12.split('/')[5], 'not-a-token'))).status).toBe(401)
  })
})

describe('page streaming', () => {
  it('lists the page count of a real CBZ and serves single pages', async () => {
    const pages: Record<string, Uint8Array> = { 'p10.png': png(1, 2, 3), 'p2.png': png(4, 5, 6), 'p1.jpg': png(7, 8, 9), 'notes.txt': new TextEncoder().encode('hi') }
    const cbz = path.join(dir, 'Panel Two.cbz')
    writeFileSync(cbz, zip(pages))
    const work = await addWork(sequelize, { title: 'Panel Two', editions: [{ format: 'comic', holdings: [{ kind: 'local', libraryId: comicsId, files: [{ path: cbz }] }] }] })
    const feed = await request(app).get('/opds/v1.2/all').set('Authorization', basic)
    expect(feed.text).toContain('xmlns:pse="http://vaemendis.net/opds-pse/ns"')
    const link = /rel="http:\/\/vaemendis.net\/opds-pse\/stream" href="([^"]+)" type="image\/jpeg" pse:count="(\d+)"/.exec(feed.text)!
    expect(link[2]).toBe('3')
    // The fake CBZ gets no streaming link.
    expect(feed.text.match(/opds-pse\/stream/g)).toHaveLength(1)
    const url = (n: number) => link[1].replace(/&amp;/g, '&').replace('{pageNumber}', String(n)).replace('{maxWidth}', '800')
    // Pages in natural order: p1, p2, p10.
    const first = await request(app).get(url(0)).set('Authorization', basic).expect(200)
    expect(first.headers['content-type']).toBe('image/jpeg')
    expect(Buffer.compare(first.body, Buffer.from(pages['p1.jpg']))).toBe(0)
    const third = await request(app).get(url(2)).set('Authorization', basic).expect(200)
    expect(Buffer.compare(third.body, Buffer.from(pages['p10.png']))).toBe(0)
    await request(app).get(url(3)).set('Authorization', basic).expect(404)
    await request(app).get(url(0)).expect(401)
    await work.destroy()
  })
})

describe('OPDS 2.0', () => {
  it('serves JSON feeds with publications and paging metadata', async () => {
    const root = await request(app).get('/opds/v2/catalog').set('Authorization', basic)
    expect(root.headers['content-type']).toContain('application/opds+json')
    expect(root.body.navigation.map((n: { title: string }) => n.title)).toContain('Recently added')
    const feed = await request(app).get('/opds/v2/new').set('Authorization', basic)
    expect(feed.body.metadata).toMatchObject({ numberOfItems: 4, currentPage: 1 })
    expect(feed.body.publications[0].metadata.title).toBe('Panel One')
    const brass = feed.body.publications.find((p: { metadata: { title: string } }) => p.metadata.title === 'The Brass Horizon')
    expect(brass.metadata.author[0].name).toBe('Ada Example')
    expect(brass.metadata.belongsTo.series[0]).toMatchObject({ name: 'Harbor Cycle', position: 2 })
    expect(brass.links[0]).toMatchObject({ rel: 'http://opds-spec.org/acquisition', type: 'application/epub+zip' })
    const search = await request(app).get('/opds/v2/search?query=harbor').set('Authorization', basic)
    expect(search.body.publications.map((p: { metadata: { title: string } }) => p.metadata.title)).toEqual(['Quiet Harbor'])
  })
})
