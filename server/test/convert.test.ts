import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { XMLValidator } from 'fast-xml-parser'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { fb2Epub } from '../src/convert/fb2.js'
import { epubMobi, epubText } from '../src/convert/from-epub.js'
import { formatOf, targetsFor } from '../src/convert/index.js'
import { kindleEpub } from '../src/convert/kindle.js'
import { packPalm } from '../src/convert/mobi-write.js'
import { unpackHuff, unpackPalm } from '../src/convert/records.js'
import { defineConvertJobs } from '../src/convert/save.js'
import { saveUploadSettings } from '../src/housekeeping/uploads.js'
import { JobQueue } from '../src/jobs/queue.js'
import { addWork } from '../src/library/catalog.js'
import { mobiCover, mobiDetails } from '../src/library/mobi.js'
import { File, Library, User, Work } from '../src/model/index.js'
import { epubSections } from '../src/search/text.js'
import { png } from './helpers/archives.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const dir = tempDir('convert-')
const at = (name: string) => path.join(dir, name)
const put = (name: string, data: Uint8Array | string) => (writeFileSync(at(name), data), at(name))

/** The files of an EPUB, after checking that each page and list in it is well formed and every link leads somewhere. */
function opened(epub: Uint8Array) {
  const files = unzipSync(epub)
  const names = new Set(Object.keys(files))
  const text = (n: string) => strFromU8(files[n])
  for (const n of names) if (/\.(xhtml|opf|xml)$/.test(n)) expect([n, XMLValidator.validate(text(n))]).toEqual([n, true])
  for (const n of names) {
    if (!n.endsWith('.xhtml')) continue
    for (const m of text(n).matchAll(/\s(?:href|src)="([^"]*)"/g)) {
      if (/^[a-z]+:/.test(m[1])) continue
      const [file, mark] = m[1].split('#')
      const to = file ? `OEBPS/${file}` : n
      expect([n, m[1], names.has(to)]).toEqual([n, m[1], true])
      if (mark) expect([n, m[1], text(to).includes(`id="${mark}"`)]).toEqual([n, m[1], true])
    }
  }
  const pages = [...names].filter((n) => n.endsWith('.xhtml') && !n.endsWith('nav.xhtml')).map(text)
  return { names, html: pages.join('\n'), opf: text('OEBPS/content.opf'), nav: text('OEBPS/nav.xhtml'), text }
}

const long = Array.from({ length: 90 }, (_, i) => `Line ${i}: the tide, the café and the море came in “slowly”.`).join(' ')
const page = (body: string) => strToU8(`<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>x</title><style>p{color:red}</style></head><body>${body}</body></html>`)
const sample = zipSync({
  mimetype: [strToU8('application/epub+zip'), { level: 0 }],
  'META-INF/container.xml': strToU8('<container><rootfiles><rootfile full-path="b/book.opf"/></rootfiles></container>'),
  'b/book.opf': strToU8(
    '<package version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Salt &amp; Café</dc:title><dc:creator>Ada Marsh</dc:creator><dc:creator>Bo Ríos</dc:creator><dc:language>es</dc:language><dc:identifier>urn:isbn:9780000000002</dc:identifier></metadata><manifest><item id="n" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/><item id="c" href="img/cover.png" properties="cover-image" media-type="image/png"/><item id="p" href="img/a%20b.png" media-type="image/png"/><item id="a" href="t/one.xhtml" media-type="application/xhtml+xml"/><item id="z" href="t/two.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/><itemref idref="z"/></spine></package>'
  ),
  'b/nav.xhtml': page('<nav epub:type="toc"><ol><li><a href="t/one.xhtml">First light</a><ol><li><a href="t/one.xhtml#mid">Midway</a></li></ol></li><li><a href="t/two.xhtml">Notes</a></li></ol></nav>'),
  'b/t/one.xhtml': page(`<h1>First light</h1><p>${long}</p><h2 id="mid">Midway</h2><p>See <a href="two.xhtml#n1">the note</a> and <a href="https://example.org/?a=1&amp;b=2">more</a>.</p><p><img alt="Rope" src="../img/a%20b.png"/></p><p>${long}</p>`),
  'b/t/two.xhtml': page('<h1>Notes</h1><p>None.</p><p id="n1">The note itself. <a href="one.xhtml#mid">Back</a></p>'),
  'b/img/cover.png': png(8, 12),
  'b/img/a b.png': png(5, 5)
})

describe('packing', () => {
  it('packs text as Kindles do and back', () => {
    const all = Buffer.from(Array.from({ length: 256 }, (_, i) => i))
    for (const data of [Buffer.from(long).subarray(0, 4096), all, Buffer.from('a'), Buffer.from('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  A B'), Buffer.alloc(0)]) expect(unpackPalm(packPalm(data)).equals(data)).toBe(true)
    expect(packPalm(Buffer.from(long).subarray(0, 4096)).length).toBeLessThan(2500)
  })

  it('reads the packing with phrases, which can hold packed phrases', () => {
    // Codes of eight bits, each for the phrase as many places from the end; the last phrase is itself packed.
    const huff = Buffer.alloc(24 + 256 * 4 + 64 * 4)
    huff.write('HUFF')
    huff.writeUInt32BE(24, 4)
    huff.writeUInt32BE(24, 8)
    huff.writeUInt32BE(24 + 1024, 12)
    for (let i = 0; i < 256; i++) huff.writeUInt32BE((255 << 8) | 0x80 | 8, 24 + i * 4)
    const words: [string | Buffer, boolean][] = [['tide', true], [' ', true], ['lamp', true], [Buffer.from([255, 254, 253]), false]]
    const bodies = words.map(([w, plain]) => {
      const b = Buffer.from(w as string)
      return Buffer.concat([Buffer.from([(plain ? 0x80 : 0) | (b.length >> 8), b.length & 255]), b])
    })
    const cdic = Buffer.alloc(16 + words.length * 2)
    cdic.write('CDIC')
    cdic.writeUInt32BE(16, 4)
    cdic.writeUInt32BE(words.length, 8)
    cdic.writeUInt32BE(2, 12)
    let next = words.length * 2
    bodies.forEach((b, i) => {
      cdic.writeUInt16BE(next, 16 + i * 2)
      next += b.length
    })
    const unpack = unpackHuff(huff, [Buffer.concat([cdic, ...bodies])])
    expect(unpack(Buffer.from([255, 254, 253, 254, 252])).toString()).toBe('tide lamp tide lamp')
    expect(unpack(Buffer.from([252])).toString()).toBe('tide lamp')
    expect(() => unpack(Buffer.from([9]))).toThrow('damaged')
  })
})

describe('books', () => {
  it('makes a MOBI of an EPUB, and an EPUB of that', () => {
    const mobi = put('salt.mobi', epubMobi(put('salt.epub', sample)))
    expect(mobiDetails(mobi)).toMatchObject({ title: 'Salt & Café', authors: ['Ada Marsh', 'Bo Ríos'], language: 'es', isbn: '9780000000002' })
    expect(mobiCover(mobi)!.equals(Buffer.from(png(8, 12)))).toBe(true)
    const b = opened(kindleEpub(mobi))
    expect(b.html).toContain(long)
    expect(b.opf).toContain('<dc:creator>Ada Marsh</dc:creator><dc:creator>Bo Ríos</dc:creator>')
    expect(b.opf).toContain('properties="cover-image"')
    expect(b.html).toMatch(/<a href="page-\d\.xhtml#at\d+">the note<\/a>/)
    expect(b.html).toMatch(/<span id="at\d+"><\/span>The note itself/)
    expect(b.html).toContain('<a href="https://example.org/?a=1&amp;b=2">more</a>')
    expect(b.html).toMatch(/<img src="image-\d\.png" alt=""\/>/)
    expect(b.nav).toContain('First light')
  })

  it('puts an AZW3 back together', () => {
    const b = opened(kindleEpub(path.join(here, 'fixtures', 'kindle.azw3')))
    expect(b.opf).toContain('<dc:title>The Harbor &amp; Café</dc:title>')
    expect(b.opf).toContain('urn:isbn:9780000000002')
    // The contents keep their levels, links their places, and the look its style sheet and font.
    expect(b.nav).toMatch(/<li><a href="[^"]+">Chapter 1: The &amp; Tide<\/a><ol><li><a href="[^"]+#sub">Section two of 1<\/a><\/li><\/ol><\/li>/)
    expect(b.html).toMatch(/<a href="part-\d+\.xhtml#n2"/)
    expect(b.html).toMatch(/<svg[\s\S]*<image[^>]*href="image-\d+\.png"/)
    expect(b.html).not.toMatch(/kindle:|\said=/)
    const css = [...b.names].filter((n) => n.endsWith('.css')).map(b.text).join('')
    expect(css).toMatch(/url\(["']?font-\d+\.ttf/)
    expect(css).not.toContain('kindle:')
    expect(b.html).toContain('naïve')
  })

  it('makes an EPUB of a FictionBook in an old encoding', () => {
    const xml = `<?xml version="1.0" encoding="windows-1251"?><FictionBook xmlns:l="http://www.w3.org/1999/xlink"><description><title-info><author><first-name>Анна</first-name><last-name>Море</last-name></author><book-title>Маяк</book-title><lang>ru</lang><coverpage><image l:href="#c.png"/></coverpage></title-info></description>
<body><title><p>Маяк</p></title><section id="s1"><title><p>Глава</p><p>Первая</p></title><p>Свет <emphasis>горит</emphasis><a l:href="#n1" type="note">[1]</a>.</p><empty-line/><poem><stanza><v>Раз</v><v>Два</v></stanza></poem><section><title><p>Часть</p></title><p>Море &amp; ветер</p></section></section></body>
<body name="notes"><section id="n1"><title><p>1</p></title><p>Примечание</p></section></body><binary id="c.png" content-type="image/png">${Buffer.from(png(4, 6)).toString('base64')}</binary></FictionBook>`
    const old = Buffer.from([...xml].map((c) => (c >= 'А' && c <= 'я' ? c.charCodeAt(0) - 0x410 + 0xc0 : c.charCodeAt(0))))
    const b = opened(fb2Epub(put('old.fb2', old)))
    expect(b.opf).toContain('<dc:creator>Анна Море</dc:creator>')
    expect(b.html).toContain('<h1>Глава<br/>Первая</h1>')
    expect(b.html).toContain('<h2>Часть</h2>')
    expect(b.html).toMatch(/Свет <em>горит<\/em><a href="page-\d\.xhtml#n1">\[1\]<\/a>/)
    expect(b.html).toContain('Раз<br/>Два')
    expect(b.nav).toContain('Глава Первая')
    expect(() => fb2Epub(put('bad.fb2', '<html/>'))).toThrow('damaged')
  })

  it('writes plain text', () => {
    const text = strFromU8(epubText(put('t.epub', sample)))
    expect(text).toContain('See the note and more.')
    expect(text).toMatch(/Midway\n\n/)
  })

  it('says why a Kindle book can\'t be read', () => {
    const data = readFileSync(path.join(here, 'fixtures', 'kindle.azw3'))
    const first = data.readUInt32BE(78)
    const locked = Buffer.from(data)
    locked.writeUInt16BE(2, first + 12)
    expect(() => kindleEpub(put('locked.azw3', locked))).toThrow('locked')
    expect(() => kindleEpub(put('short.azw3', data.subarray(0, 5000)))).toThrow('damaged')
    expect(() => kindleEpub(put('no.mobi', 'hello'))).toThrow("isn't a Kindle book")
  })
})

describe('over the web', () => {
  let app: ReturnType<typeof createApp>
  let queue: JobQueue
  let ana: Record<string, string>
  let fileId = ''
  let workId = ''
  const parse = (r: request.Test) =>
    r.buffer(true).parse((res, done) => {
      const parts: Buffer[] = []
      res.on('data', (c: Buffer) => parts.push(c))
      res.on('end', () => done(null, Buffer.concat(parts)))
    })
  const keep = async (id: string, to: string) => {
    const res = await request(app).post(`/api/v2/files/${id}/as/${to}`).set(ana)
    if (res.status !== 202) return { status: res.status, error: res.body.error as string }
    await queue.drain()
    return (await request(app).get(`/api/v2/files/conversions/${res.body.jobId}`).set(ana)).body as { status: string; error: string | null; holdingId: string }
  }

  beforeAll(async () => {
    process.env.CACHE_DIR = tempDir('convert-cache')
    delete process.env.EBOOK_CONVERT_PATH
    const db = await freshDatabase()
    queue = new JobQueue()
    defineConvertJobs(queue, db)
    app = createApp(db, { queue })
    const who = await userWithToken('ana', 'user')
    ana = who.auth
    const library = await Library.create({ name: 'Books', type: 'books', folders: [dir] })
    copyFileSync(path.join(here, 'fixtures', 'kindle.azw3'), at('Harbor.azw3'))
    const work = await addWork(db, { title: 'Harbor', editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId: library.get('id') as string, files: [{ path: at('Harbor.azw3') }] }] }] })
    workId = work.get('id') as string
    fileId = (await File.findOne())!.get('id') as string
  })
  afterAll(() => queue.stop())

  it('offers the formats this server can write', async () => {
    expect(targetsFor('a.azw3')).toEqual(['epub', 'kepub', 'mobi', 'txt'])
    expect(targetsFor('a.epub')).toEqual(['kepub', 'mobi', 'txt'])
    expect(targetsFor('a.kepub.epub')).toEqual(['mobi', 'txt'])
    expect(targetsFor('a.pdf')).toEqual([])
    expect(targetsFor('a.mp3')).toEqual([])
    expect(formatOf('/x/A.KEPUB.epub')).toBe('kepub')
    process.env.EBOOK_CONVERT_PATH = 'convert-it'
    expect(targetsFor('a.pdf')).toEqual(['epub', 'kepub', 'mobi', 'txt', 'azw3'])
    expect(targetsFor('a.cbz')).toEqual([])
    delete process.env.EBOOK_CONVERT_PATH
    const shown = await request(app).get(`/api/v2/works/${workId}`).set(ana)
    expect(shown.body.editions[0].holdings[0].files[0].convertsTo).toEqual(['epub', 'kepub', 'mobi', 'txt'])
  })

  it('sends a converted copy to those who may download', async () => {
    const got = await parse(request(app).get(`/api/v2/files/${fileId}/as/epub`).set(ana))
    expect(got.status).toBe(200)
    expect(got.headers['content-disposition']).toContain('Harbor.epub')
    expect(epubSections(new Uint8Array(got.body as Buffer)).map((s) => s.text).join()).toContain('TARGET2')
    expect((await parse(request(app).get(`/api/v2/files/${fileId}/as/kepub`).set(ana))).headers['content-disposition']).toContain('Harbor.kepub.epub')
    expect((await request(app).get(`/api/v2/files/${fileId}/as/pdf`).set(ana)).status).toBe(400)
    await User.update({ canDownload: false }, { where: { username: 'ana' } })
    expect((await request(app).get(`/api/v2/files/${fileId}/as/epub`).set(ana)).status).toBe(403)
    await User.update({ canDownload: true }, { where: { username: 'ana' } })
  })

  it('keeps one in the library, beside the book it came from', async () => {
    expect(await keep(fileId, 'epub')).toMatchObject({ status: 403 })
    await saveUploadSettings({ members: true })
    expect(await keep(fileId, 'epub')).toMatchObject({ status: 'done', error: null })
    expect(existsSync(at('Harbor.epub'))).toBe(true)
    const shown = await request(app).get(`/api/v2/works/${workId}`).set(ana)
    expect(shown.body.editions).toHaveLength(2)
    expect(await keep(fileId, 'epub')).toMatchObject({ status: 409, error: 'The library already has this book as EPUB' })
    expect(await Work.count()).toBe(1)
  })
})
