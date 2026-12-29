import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { XMLValidator } from 'fast-xml-parser'
import { strFromU8, strToU8, unzipSync } from 'fflate'
import type { Sequelize } from 'sequelize'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { readableEpub } from '../src/documents/cache.js'
import { documentEpub } from '../src/documents/epub.js'
import { mediaGroups } from '../src/housekeeping/inbox.js'
import { addWork } from '../src/library/catalog.js'
import { readFileDetails } from '../src/library/file-details.js'
import { Library } from '../src/model/index.js'
import { epubSections, readSections } from '../src/search/text.js'
import { png, zip } from './helpers/archives.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

const dir = tempDir('documents-')
const write = (name: string, data: string | Uint8Array) => {
  const p = path.join(dir, name)
  mkdirSync(path.dirname(p), { recursive: true })
  writeFileSync(p, data)
  return p
}

/** The book a document becomes: its chapters' names, and all its pages as one string. */
function book(name: string, data: string | Uint8Array) {
  const epub = documentEpub(write(name, data))
  const files = unzipSync(epub)
  const pages = Object.entries(files).filter(([n]) => n.endsWith('.xhtml') && !n.endsWith('nav.xhtml'))
  // Reading apps refuse a page that isn't well formed.
  for (const [n, d] of Object.entries(files)) if (/\.(xhtml|opf|xml)$/.test(n)) expect([n, XMLValidator.validate(strFromU8(d))]).toEqual([n, true])
  return { files, chapters: epubSections(epub).map((s) => s.chapter), html: pages.map(([, d]) => strFromU8(d)).join('\n'), nav: strFromU8(files['OEBPS/nav.xhtml']), opf: strFromU8(files['OEBPS/content.opf']) }
}

describe('text files', () => {
  it('finds the chapters and joins lines broken to fit a screen', () => {
    const b = book('harbor.txt', 'CHAPTER I\r\n\r\nThe bell rang over\r\nthe harbor & the <pier>.\r\n\r\nNobody came.\r\n\r\nChapter 2: The Tide\r\n\r\nIt rose.\r\n')
    expect(b.chapters).toEqual(['CHAPTER I', 'Chapter 2: The Tide'])
    expect(b.html).toContain('<p>The bell rang over the harbor &amp; the &lt;pier&gt;.</p>')
    expect(b.nav).toContain('Chapter 2: The Tide')
    expect(b.opf).toContain('<dc:title>harbor</dc:title>')
  })

  it('takes each line as a paragraph when there are no empty lines', () => {
    expect(book('lines.txt', 'One.\nTwo.').html).toContain('<p>One.</p>\n<p>Two.</p>')
  })

  it('reads old Windows text and UTF-16', () => {
    expect(book('old.txt', new Uint8Array([0x63, 0x61, 0x66, 0xe9, 0x20, 0x93, 0x68, 0x69, 0x94])).html).toContain('café “hi”')
    expect(book('wide.txt', new Uint8Array([0xff, 0xfe, 0x48, 0, 0xe9, 0])).html).toContain('Hé')
  })
})

describe('Markdown', () => {
  it('keeps headings, emphasis, lists, quotes, code and links', () => {
    const b = book('notes.md', '---\ntitle: Field Notes\nauthor: Ada Marsh\n---\n# First\n\nSome **bold** and *leaning* text with `a<b`.\n\n- one\n- two\n\n1. first\n2. second\n\n> quoted\n\n```\nx < 1\n```\n\n[site](https://example.org/a?b=1&c=2) [bad](javascript:alert(1))\n\n# Second\n\nsnake_case_name stays <script>alert(1)</script>')
    expect(b.chapters).toEqual(['First', 'Second'])
    expect(b.html).toContain('Some <strong>bold</strong> and <em>leaning</em> text with <code>a&lt;b</code>.')
    expect(b.html).toContain('<ul>\n<li>one</li>\n<li>two</li>\n</ul>')
    expect(b.html).toContain('<ol>\n<li>first</li>\n<li>second</li>\n</ol>')
    expect(b.html).toContain('<blockquote>\n<p>quoted</p>\n</blockquote>')
    expect(b.html).toContain('<pre>x &lt; 1</pre>')
    expect(b.html).toContain('<a href="https://example.org/a?b=1&amp;c=2">site</a>')
    expect(b.html).toContain('snake_case_name')
    expect(b.html).not.toMatch(/javascript:|<script/)
    expect(b.opf).toContain('<dc:title>Field Notes</dc:title>')
    expect(b.opf).toContain('Ada Marsh')
  })
})

describe('web pages', () => {
  it('keeps the text and drops what could run or load from elsewhere', () => {
    const b = book('page.html', '<!doctype html><html><head><title>Tide &amp; Time</title><style>p{}</style></head><body onload="x()"><h1>One</h1><p onclick="x()">Hello<br>there <b>you<i>two</b></i> &nbsp;&copy; <img src="https://example.org/spy.gif"><script>alert(1)</script></p><h1>Two</h1><ul><li>a<li>b</ul><iframe src="x"></iframe><p>End')
    expect(b.chapters).toEqual(['One', 'Two'])
    expect(b.html).toContain('Hello<br/>there <b>you<i>two</i></b>')
    expect(b.html).toContain('<li>a</li><li>b</li>')
    expect(b.html).not.toMatch(/onclick|onload|script|spy|iframe|<style/)
    expect(b.opf).toContain('<dc:title>Tide &amp; Time</dc:title>')
  })
})

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
const docx = (body: string, extra: Record<string, Uint8Array> = {}) =>
  zip({
    'word/document.xml': strToU8(`<?xml version="1.0"?><w:document ${W}><w:body>${body}<w:sectPr/></w:body></w:document>`),
    'word/styles.xml': strToU8(`<w:styles ${W}><w:style w:type="paragraph" w:styleId="Ttulo1"><w:name w:val="heading 1"/></w:style></w:styles>`),
    'word/_rels/document.xml.rels': strToU8('<Relationships><Relationship Id="r1" Type="x/image" Target="media/a.png"/><Relationship Id="r2" Type="x/hyperlink" Target="https://example.org/" TargetMode="External"/></Relationships>'),
    'word/media/a.png': png(1, 2, 3),
    ...extra
  })
const run = (text: string, props = '') => `<w:r><w:rPr>${props}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`

describe('Word documents', () => {
  it('keeps chapters, emphasis, lists, tables, links, pictures and notes', () => {
    const b = book('report.docx', docx(
      `<w:p><w:pPr><w:pStyle w:val="Ttulo1"/></w:pPr>${run('Uno')}</w:p>` +
      `<w:p>${run('Plain ')}${run('bold', '<w:b/>')}${run(' not', '<w:b w:val="0"/>')}${run(' lean', '<w:i/>')}<w:r><w:br/></w:r>${run('A &amp; B')}<w:r><w:footnoteReference w:id="2"/></w:r></w:p>` +
      `<w:p><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr>${run('item')}</w:p>` +
      `<w:p><w:hyperlink r:id="r2">${run('site')}</w:hyperlink><w:r><w:drawing><a:blip r:embed="r1"/></w:drawing></w:r></w:p>` +
      `<w:p><w:pPr><w:pStyle w:val="Ttulo1"/></w:pPr>${run('Dos')}</w:p>` +
      `<w:tbl><w:tr><w:tc><w:p>${run('cell')}</w:p></w:tc></w:tr></w:tbl><w:p><w:del>${'<w:r><w:delText>gone</w:delText></w:r>'}</w:del>${run('kept')}</w:p>`,
      { 'word/footnotes.xml': strToU8(`<w:footnotes ${W}><w:footnote w:id="2"><w:p>${run('A note.')}</w:p></w:footnote></w:footnotes>`) }
    ))
    expect(b.chapters.slice(0, 2)).toEqual(['Uno', 'Dos'])
    expect(b.html).toContain('Plain <b>bold</b> not<i> lean</i><br/>A &amp; B')
    expect(b.html).toContain('<li>item</li>')
    expect(b.html).toContain('<a href="https://example.org/">site</a>')
    expect(b.html).toMatch(/<img src="images\/1\.png" alt=""\/>/)
    expect(b.files['OEBPS/images/1.png']).toEqual(png(1, 2, 3))
    expect(b.html).toMatch(/<table>.*cell.*<\/table>/s)
    expect(b.html).toContain('A note.')
    expect(b.html).not.toContain('gone')
  })

  it('says so when the file is not what its name says', () => {
    expect(() => documentEpub(write('fake.docx', 'nothing'))).toThrow(/could not be read/)
  })
})

describe('OpenDocument text', () => {
  it('keeps chapters, emphasis, lists and spaces', () => {
    const content = `<office:document-content xmlns:office="o" xmlns:text="t" xmlns:style="s" xmlns:fo="f" xmlns:draw="d" xmlns:xlink="x" xmlns:table="tb"><office:automatic-styles><style:style style:name="T1"><style:text-properties fo:font-weight="bold"/></style:style></office:automatic-styles><office:body><office:text><text:h text:outline-level="1">One</text:h><text:p>Hi <text:span text:style-name="T1">bold</text:span><text:s text:c="2"/>end<text:line-break/>next</text:p><text:list><text:list-item><text:p>item</text:p></text:list-item></text:list><text:p><draw:frame><draw:image xlink:href="Pictures/a.png"/></draw:frame></text:p><text:h text:outline-level="1">Two</text:h><text:p>x</text:p></office:text></office:body></office:document-content>`
    const b = book('letter.odt', zip({ 'content.xml': strToU8(content), 'Pictures/a.png': png(4, 5, 6) }))
    expect(b.chapters).toEqual(['One', 'Two'])
    expect(b.html).toContain('Hi <b>bold</b>\u00a0\u00a0end<br/>next')
    expect(b.html).toMatch(/<ul>\s*<li>.*item.*<\/li>\s*<\/ul>/s)
    expect(b.files['OEBPS/images/1.png']).toEqual(png(4, 5, 6))
  })
})

describe('RTF', () => {
  it('reads accents, emphasis and headings, and skips what is not text', () => {
    const b = book('old.rtf', String.raw`{\rtf1\ansi\ansicpg1252\uc1{\fonttbl{\f0 Arial;}}{\info{\title My Letter}{\author Ada Marsh}}{\*\generator Secret;}\pard\outlinelevel0 One\par\pard Caf\'e9 {\b bold} \u8364? a\{b\}\line next\tab x\par{\pict\pngblip 89504e47}\pard\outlinelevel0 Two\par\pard Fin\emdash .\par}`)
    expect(b.chapters).toEqual(['One', 'Two'])
    expect(b.html).toContain('Café <b>bold</b> € a{b}<br/>next')
    expect(b.html).toContain('Fin—.')
    expect(b.html).not.toMatch(/Arial|Secret|89504e47/)
    expect(b.opf).toContain('<dc:title>My Letter</dc:title>')
  })
})

describe('in the library', () => {
  let sequelize: Sequelize
  let auth: Record<string, string>
  let other: Record<string, string>
  beforeAll(async () => {
    sequelize = await freshDatabase()
    auth = (await userWithToken('documents', 'user')).auth
    other = (await userWithToken('documents-other', 'user')).auth
    const lib = await Library.create({ name: 'Papers', type: 'books', folders: [dir] })
    const holding = (p: string) => [{ kind: 'local' as const, libraryId: lib.get('id') as string, files: [{ path: p }] }]
    await addWork(sequelize, { title: 'Harbor', editions: [{ format: 'ebook', holdings: holding(write('lib/Harbor.txt', 'Chapter 1\n\nThe bell.')) }] })
    await addWork(sequelize, { title: 'Broken', editions: [{ format: 'ebook', holdings: holding(write('lib/Broken.docx', 'no')) }] })
  })
  afterAll(() => sequelize.close())

  const fileOf = async (title: string) => {
    const app = createApp(sequelize)
    const list = await request(app).get(`/api/v2/works?q=${title}`).set(auth)
    return (await request(app).get(`/api/v2/works/${list.body.works[0].id}`).set(auth)).body.editions[0].holdings[0].files[0]
  }

  it('offers and serves the book a document becomes', async () => {
    const app = createApp(sequelize)
    const f = await fileOf('Harbor')
    expect(f.readUrl).toBe(`/api/v2/files/${f.id}/epub`)
    const res = await request(app).get(f.readUrl).set(auth).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = []
      r.on('data', (c: Buffer) => chunks.push(c)).on('end', () => cb(null, Buffer.concat(chunks)))
    })
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toContain('application/epub+zip')
    expect(epubSections(new Uint8Array(res.body))[0].text).toContain('The bell.')
    expect((await request(app).get(f.readUrl)).status).toBe(401)
    expect((await request(app).get((await fileOf('Broken')).readUrl).set(other)).status).toBe(422)
    expect((await request(app).get(`/api/v2/files/${f.id}/cbz`).set(auth)).status).toBe(400)
  })

  it('makes it once, and searches it by the same chapters the reader opens', async () => {
    const p = write('twice.md', '# A\n\nneedle\n\n# B\n\nhay')
    expect(await readableEpub(p)).toBe(await readableEpub(p))
    const found = (await readSections(p)).find((s) => s.text.includes('needle'))
    expect(epubSections(new Uint8Array(readFileSync(await readableEpub(p)))).map((s) => s.href)).toContain(found?.href)
  })

  it('takes a document as a book, but not the notes kept beside one', async () => {
    write('scan/Essay/Essay.docx', docx(`<w:p>${run('x')}</w:p>`))
    write('scan/Tide/Tide.epub', 'x')
    write('scan/Tide/about.html', 'x')
    write('scan/Tide/README.md', 'x')
    write('scan/Song/01.mp3', 'x')
    write('scan/Song/02.mp3', 'x')
    write('scan/Song/info.txt', 'x')
    write('scan/Alone/readme.txt', 'x')
    write('scan/Page/Poem.html', 'x')
    const groups = await mediaGroups(path.join(dir, 'scan'))
    expect(groups.map((g) => `${path.basename(g.path)}:${g.files.length}`).sort()).toEqual(['Essay.docx:1', 'Poem.html:1', 'Song:2', 'Tide.epub:1'])
  })

  it('reads the title and writer a Word file names', async () => {
    const core = (title: string, by: string) => ({ 'docProps/core.xml': strToU8(`<cp:coreProperties xmlns:cp="c" xmlns:dc="d"><dc:title>${title}</dc:title><dc:creator>${by}</dc:creator></cp:coreProperties>`) })
    expect(await readFileDetails(write('named.docx', docx('', core('The Long Pier', 'Ada Marsh'))))).toMatchObject({ title: 'The Long Pier', authors: ['Ada Marsh'] })
    expect(await readFileDetails(write('unnamed.docx', docx('', core('', 'user'))))).toBeNull()
  })
})
