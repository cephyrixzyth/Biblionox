import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { strToU8, zipSync } from 'fflate'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { looksLike } from '../src/catalogues/formats.js'
import { fillSearch, plain, readCatalogue, searchTemplate } from '../src/catalogues/parse.js'
import { defineCatalogueJobs } from '../src/catalogues/service.js'
import { hashPassword } from '../src/auth/index.js'
import { saveUploadSettings } from '../src/housekeeping/uploads.js'
import { JobQueue } from '../src/jobs/queue.js'
import { Catalogue, Edition, File, Holding, Library, User, Work } from '../src/model/index.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

const ACQ = 'http://opds-spec.org/acquisition'
const HERE = 'https://books.example/opds/new?page=1'

const atom = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/terms/" xmlns:opds="http://opds-spec.org/2010/catalog" xmlns:thr="http://purl.org/syndication/thread/1.0" xmlns:os="http://a9.com/-/spec/opensearch/1.1/">
  <id>x</id><title>New &amp; noted</title><os:totalResults>812</os:totalResults>
  <link rel="self" href="/opds/new?page=1" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/>
  <link rel="next" href="?page=2" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/>
  <link rel="search" href="/search.xml" type="application/opensearchdescription+xml"/>
  <link rel="http://opds-spec.org/facet" href="?lang=es" title="Spanish" opds:facetGroup="Language" thr:count="12"/>
  <link rel="http://opds-spec.org/facet" href="?lang=en" title="English" opds:facetGroup="Language" opds:activeFacet="true"/>
  <entry><id>nav</id><title>By author</title><content type="text">Everyone, A to Z</content>
    <link rel="subsection" href="/opds/authors" type="application/atom+xml;profile=opds-catalog;kind=navigation" thr:count="90"/></entry>
  <entry><id>urn:1</id><title>The Salt Road</title><author><name>Ines Vale</name></author><author><name>Tom Oake</name></author>
    <dc:language>en</dc:language><dc:publisher>Quay</dc:publisher><dc:issued>1911</dc:issued><category term="sea" label="Sea stories"/>
    <summary type="text">short</summary>
    <content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>A <b>long</b> road.</p><p>Salt &amp; wind.</p><script>x()</script></div></content>
    <link rel="http://opds-spec.org/image" href="/c/1.jpg" type="image/jpeg"/><link rel="http://opds-spec.org/image/thumbnail" href="/c/1s.jpg" type="image/jpeg"/>
    <link rel="alternate" href="/book/1" type="text/html"/>
    <link rel="${ACQ}" href="/d/1.pdf" type="application/pdf"/>
    <link rel="${ACQ}/open-access" href="/d/1.epub" type="application/epub+zip" length="2048"/>
    <link rel="${ACQ}/open-access" href="/d/1.html" type="text/html"/></entry>
  <entry><id>urn:2</id><title>For Sale</title><author><name>B</name></author>
    <link rel="${ACQ}/buy" href="/buy/2" type="text/html"/>
    <link rel="${ACQ}/sample" href="/s/2.epub" type="application/epub+zip"/></entry>
  <entry><id>urn:3</id><title>On loan</title>
    <link rel="${ACQ}" href="/loan/3" type="application/vnd.adobe.adept+xml"><opds:indirectAcquisition type="application/epub+zip"/></link>
    <link rel="alternate" href="javascript:alert(1)" type="text/html"/></entry>
  <entry><id>urn:4</id><title>By its name</title><link rel="${ACQ}" href="/d/4.cbz?k=1" type="application/zip"/></entry>
</feed>`

describe('reading catalogue pages', () => {
  it('reads an Atom catalogue', () => {
    const p = readCatalogue(atom, HERE)
    expect(p).toMatchObject({ title: 'New & noted', total: 812, next: 'https://books.example/opds/new?page=2', search: { description: 'https://books.example/search.xml' } })
    expect(p.places).toEqual([{ title: 'By author', url: 'https://books.example/opds/authors', about: 'Everyone, A to Z', count: 90 }])
    expect(p.filters).toEqual([{ group: 'Language', links: [{ title: 'Spanish', url: 'https://books.example/opds/new?lang=es', active: false, count: 12 }, { title: 'English', url: 'https://books.example/opds/new?lang=en', active: true }] }])
    expect(p.books[0]).toMatchObject({
      title: 'The Salt Road',
      authors: ['Ines Vale', 'Tom Oake'],
      language: 'en',
      publisher: 'Quay',
      published: '1911',
      subjects: ['Sea stories'],
      summary: 'A long road.\nSalt & wind.',
      cover: 'https://books.example/c/1s.jpg',
      files: [{ url: 'https://books.example/d/1.epub', format: 'epub', size: 2048 }, { url: 'https://books.example/d/1.pdf', format: 'pdf' }]
    })
    // What is only sold, lent or sampled has no file to add, and scripts are no address.
    expect(p.books[1]).toMatchObject({ files: [], elsewhere: 'https://books.example/buy/2' })
    expect(p.books[2]).toMatchObject({ files: [], elsewhere: 'https://books.example/loan/3' })
    expect(p.books[3].files).toEqual([{ url: 'https://books.example/d/4.cbz?k=1', format: 'cbz' }])
  })

  it('reads a JSON catalogue', () => {
    const p = readCatalogue(
      JSON.stringify({
        metadata: { title: { en: 'Front page' } },
        links: [{ rel: 'search', href: '/find{?query,title}', type: 'application/opds+json', templated: true }, { rel: 'next', href: '/2' }],
        navigation: [{ title: 'All', href: '/all', type: 'application/opds+json' }],
        groups: [{ metadata: { title: 'New' }, links: [{ rel: 'self', href: '/new' }], publications: [{ metadata: { title: 'Kelp', author: [{ name: 'Mar Azul' }], language: ['es'], belongsTo: { series: { name: 'Tides', position: 2 } } }, links: [{ rel: `${ACQ}/open-access`, href: 'k.epub', type: 'application/epub+zip' }], images: [{ href: 'big.jpg', width: 1200 }, { href: 'mid.jpg', width: 300 }] }] }],
        facets: [{ metadata: { title: 'Sort' }, links: [{ title: 'Newest', href: '?s=n', rel: 'self' }] }]
      }),
      'https://books.example/v2/'
    )
    expect(p.places.map((x) => [x.title, x.url])).toEqual([['All', 'https://books.example/all'], ['New', 'https://books.example/new']])
    expect(p.books[0]).toMatchObject({ title: 'Kelp', authors: ['Mar Azul'], language: 'es', series: { name: 'Tides', position: '2' }, cover: 'https://books.example/v2/mid.jpg', files: [{ url: 'https://books.example/v2/k.epub', format: 'epub' }] })
    expect(fillSearch(p.search!.template!, 'sea & salt')).toBe('https://books.example/find?query=sea%20%26%20salt')
    expect(p.filters[0].links[0]).toMatchObject({ active: true })
  })

  it('refuses what is no catalogue, and reads search descriptions', () => {
    expect(() => readCatalogue('<html><body>hi</body></html>', HERE)).toThrow()
    expect(() => readCatalogue('{"a":1}', HERE)).toThrow()
    expect(() => readCatalogue('hello', HERE)).toThrow()
    const t = searchTemplate('<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/"><Url type="text/html" template="/h?q={searchTerms}"/><Url type="application/atom+xml" template="/o?q={searchTerms}&amp;p={startPage?}&amp;l={language?}"/></OpenSearchDescription>', HERE)
    expect(fillSearch(t!, 'día')).toBe('https://books.example/o?q=d%C3%ADa&p=1&l=')
    expect(plain('&lt;p&gt;One&lt;/p&gt;&lt;p&gt;Two&lt;/p&gt;')).toBe('One\nTwo')
  })

  it('knows a file by how it begins', () => {
    expect(looksLike('epub', Buffer.from('PK\u0003\u0004'))).toBe(true)
    expect(looksLike('epub', Buffer.from('<html>'))).toBe(false)
    expect(looksLike('txt', Buffer.from('  <!DOCTYPE html>'))).toBe(false)
    expect(looksLike('mobi', Buffer.concat([Buffer.alloc(60), Buffer.from('BOOKMOBI')]))).toBe(true)
  })
})

describe('browsing and adding', () => {
  let site: Server
  let origin: Server
  let base = ''
  let home = ''
  let folder = ''
  let app: ReturnType<typeof createApp>
  let queue: JobQueue
  let admin: Record<string, string>
  let ana: Record<string, string>
  let bo: Record<string, string>
  let id = ''
  const seen: { path: string; auth?: string }[] = []
  const epub = Buffer.from(zipSync({ mimetype: strToU8('application/epub+zip'), 'a.opf': strToU8('<package/>') }))
  const listen = (s: Server) => new Promise<string>((done) => s.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)))
  const page = (query: Record<string, string> = {}, as = ana) => request(app).get(`/api/v2/catalogues/${id}/page`).set(as).query(query)
  const add = async (body: object, as = ana) => {
    const res = await request(app).post(`/api/v2/catalogues/${id}/add`).set(as).send(body)
    if (!res.body.jobId) return res.body as { error: string; workId?: string }
    await queue.drain()
    return (await request(app).get(`/api/v2/catalogues/jobs/${res.body.jobId}`).set(as)).body as { status: string; error: string | null; workId: string }
  }

  beforeAll(async () => {
    site = createServer((req, res) => {
      const at = req.url ?? ''
      seen.push({ path: at, auth: req.headers.authorization })
      if (at.startsWith('/locked') && req.headers.authorization !== `Basic ${Buffer.from('ana:s3a').toString('base64')}`) return void res.writeHead(401).end()
      const send = (type: string, body: string | Buffer) => void res.writeHead(200, { 'Content-Type': type }).end(body)
      if (at === '/locked/opds' || at.startsWith('/opds')) return send('application/atom+xml', atom)
      if (at === '/search.xml') return send('application/opensearchdescription+xml', '<OpenSearchDescription><Url type="application/atom+xml" template="/opds/find?q={searchTerms}"/></OpenSearchDescription>')
      if (at === '/d/1.epub') return send('application/epub+zip', epub)
      if (at === '/d/1.pdf') return send('text/html', '<html>Please sign in</html>')
      if (at === '/d/4.cbz?k=1') return send('application/zip', epub)
      if (at === '/c/1s.jpg') return send('image/jpeg', Buffer.from([0xff, 0xd8]))
      if (at === '/c/bad.svg') return send('image/svg+xml', '<svg/>')
      if (at === '/away') return void res.writeHead(302, { Location: `${home}/opds/v1.2` }).end()
      send('text/html', '<html>shop</html>')
    })
    base = await listen(site)
    const db = await freshDatabase()
    queue = new JobQueue()
    defineCatalogueJobs(queue, db)
    app = createApp(db, { queue })
    origin = createServer(app)
    home = await listen(origin)
    admin = (await userWithToken('root')).auth
    ana = (await userWithToken('ana', 'user')).auth
    const young = await userWithToken('bo', 'user')
    bo = young.auth
    await User.update({ maxAgeRating: 12 }, { where: { id: young.id } })
    await User.update({ passwordHash: await hashPassword('a long password') }, { where: { username: 'root' } })
    await saveUploadSettings({ members: true })
    folder = tempDir('catalogue')
    mkdirSync(path.join(folder, 'comics'))
    await Library.create({ name: 'Books', type: 'books', folders: [folder] })
    await Library.create({ name: 'Comics', type: 'comics', folders: [path.join(folder, 'comics')] })
  })
  afterAll(async () => {
    await queue.stop()
    await Promise.all([site, origin].map((s) => new Promise((r) => s.close(r))))
  })

  it('lets admins list catalogues, after a look at each', async () => {
    const make = (body: object, as = admin) => request(app).post('/api/v2/catalogues').set(as).send(body)
    expect((await make({ url: `${base}/opds` }, ana)).status).toBe(403)
    expect((await make({ url: `${base}/shop` })).body.error).toMatch(/no book catalogue/)
    expect((await make({ url: '' })).body.error).toMatch(/address of the catalogue/)
    expect((await make({ url: `${base}/locked/opds` })).body.error).toMatch(/name and password/)
    const ok = await make({ url: `${base}/locked/opds`, username: 'ana', password: 's3a' })
    expect(ok.status).toBe(201)
    expect(ok.body).toMatchObject({ name: 'New & noted', username: 'ana' })
    expect(ok.body.password).not.toBe('s3a')
    id = ok.body.id
    expect((await Catalogue.findByPk(id))!.get('password')).not.toContain('s3a')
    // Saving again keeps the password, but not for another address.
    const patch = (body: object) => request(app).patch(`/api/v2/catalogues/${id}`).set(admin).send(body)
    expect((await patch({ name: 'Locked', password: ok.body.password })).body).toMatchObject({ name: 'Locked', username: 'ana' })
    expect((await patch({ url: `${home}/opds/v1.2` })).body.error).toMatch(/password again/)
    // Others see its name and nothing else.
    expect((await request(app).get('/api/v2/catalogues').set(ana)).body).toEqual({ allowed: true, mayAdd: true, catalogues: [{ id, name: 'Locked' }] })
  })

  it('keeps people with an age limit out', async () => {
    expect((await request(app).get('/api/v2/catalogues').set(bo)).body).toEqual({ allowed: false, mayAdd: false, catalogues: [] })
    expect((await page({}, bo)).status).toBe(403)
  })

  it('shows its pages and searches it', async () => {
    const front = (await page()).body
    expect(front.books[0]).toMatchObject({ title: 'The Salt Road', coverThrough: true, workId: null })
    expect((await page({ q: 'salt', search: front.search })).status).toBe(200)
    expect(seen.at(-1)).toMatchObject({ path: '/opds/find?q=salt', auth: expect.stringMatching(/^Basic /) })
    const cover = await request(app).get(`/api/v2/catalogues/${id}/cover`).query({ at: front.books[0].cover }).set(ana)
    expect([cover.status, cover.type]).toEqual([200, 'image/jpeg'])
    expect((await request(app).get(`/api/v2/catalogues/${id}/cover`).query({ at: `${base}/c/bad.svg` }).set(ana)).status).toBe(404)
  })

  it('does not reach into the home network beyond the catalogue, nor give others its password', async () => {
    const was = process.env.ALLOW_PRIVATE_FETCH
    process.env.ALLOW_PRIVATE_FETCH = 'off'
    try {
      expect((await page()).status).toBe(200)
      expect((await page({ at: `${home}/opds/v1.2` })).body.error).toMatch(/inside this network/)
      expect((await page({ at: 'file:///etc/passwd' })).status).toBe(400)
    } finally {
      if (was === undefined) delete process.env.ALLOW_PRIVATE_FETCH
      else process.env.ALLOW_PRIVATE_FETCH = was
    }
  })

  it('adds a book, files it and knows it is here', async () => {
    const [book, , , comic] = (await page()).body.books
    const done = await add({ url: book.files[0].url, format: 'epub', book })
    expect(done).toMatchObject({ status: 'done', error: null })
    const work = await Work.findByPk(done.workId)
    expect(work!.get('title')).toBe('The Salt Road')
    const file = await File.findOne()
    expect(file!.get('path')).toMatch(/Ines Vale.*The Salt Road\.epub$/)
    expect(readFileSync(file!.get('path') as string).equals(epub)).toBe(true)
    expect((await page()).body.books[0].workId).toBe(done.workId)

    const strip = await add({ url: comic.files[0].url, format: 'cbz', book: comic })
    const edition = await Edition.findOne({ where: { workId: strip.workId } })
    expect(edition!.get('format')).toBe('comic')
    expect((await Holding.findOne({ where: { editionId: edition!.get('id') } }))!.get('folder')).toContain(`${path.sep}comics${path.sep}`)
  })

  it('files nothing when it gets something else, or is asked for nonsense', async () => {
    const [book] = (await page()).body.books
    const works = await Work.count()
    await saveUploadSettings({ members: false })
    expect((await page()).status).toBe(200)
    expect((await add({ url: book.files[0].url, format: 'epub', book })).error).toMatch(/Not allowed/)
    await saveUploadSettings({ members: true })
    expect(await add({ url: book.files[1].url, format: 'pdf', book })).toMatchObject({ status: 'failed', error: 'The catalogue sent something else in place of the book' })
    expect((await add({ url: book.files[0].url, format: 'exe', book })).error).toMatch(/kind of file/)
    expect((await add({ url: book.files[0].url, format: 'epub', book: {} })).error).toMatch(/title/)
    expect(await Work.count()).toBe(works)
    expect(readdirSync(folder).filter((n) => n.endsWith('.pdf'))).toEqual([])
  })

  it('reads the catalogue another Biblionox gives, in both forms, down to the file', async () => {
    writeFileSync(path.join(folder, 'x.txt'), 'x')
    for (const at of ['/opds/v1.2', '/opds/v2']) {
      const res = await request(app).post('/api/v2/catalogues').set(admin).send({ url: `${home}${at}`, username: 'root', password: 'a long password' })
      expect(res.body.error).toBeUndefined()
      id = res.body.id
      const front = (await page()).body
      expect(front.places.length).toBeGreaterThan(2)
      const lists = await Promise.all(front.places.map(async (p: { url: string }) => (await page({ at: p.url })).body))
      const book = lists.flatMap((l) => l.books).find((b: { title: string }) => b.title === 'The Salt Road')
      expect(book).toMatchObject({ authors: expect.arrayContaining(['Ines Vale']), workId: expect.any(String) })
      expect(book.files[0].format).toBe('epub')
      const again = await add({ url: book.files[0].url, format: 'epub', book })
      expect(again).toMatchObject({ status: 'done', workId: book.workId })
      const found = (await page({ q: 'Salt', search: front.search })).body
      expect(found.books.map((b: { title: string }) => b.title)).toContain('The Salt Road')
    }
    expect((await request(app).delete(`/api/v2/catalogues/${id}`).set(admin)).status).toBe(204)
    expect((await page()).status).toBe(404)
  })
})
