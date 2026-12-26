import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { afterAll, describe, expect, it } from 'vitest'
import { buildComicInfo } from '../src/comics/comicinfo.js'
import { acceptInboxItem, scanInbox } from '../src/housekeeping/inbox.js'
import { editBook, effectiveBook } from '../src/library/book-metadata.js'
import { readFileDetails } from '../src/library/file-details.js'
import { scanLibrary } from '../src/library/scan.js'
import { peekZip } from '../src/library/zip-read.js'
import { Contributor, Edition, EditionContributor, File, InboxItem, Library, MetadataValue, Series, Work, WorkContributor, WorkSeries } from '../src/model/index.js'
import { peopleIn } from '../src/library/names.js'
import { tool } from '../src/acquisition/media.js'
import { freshDatabase } from './helpers.js'
import { rar4 } from './helpers/archives.js'
import { makeMobi } from './helpers/mobi.js'

const sequelize = await freshDatabase()
const dir = mkdtempSync(path.join(tmpdir(), 'file-details-'))
afterAll(() => sequelize.close())

/** An EPUB whose own details differ from its file name. */
function epub(meta: string, version = '3.0') {
  return zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8('<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    'OPS/book.opf': strToU8(`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="${version}"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">${meta}</metadata><manifest/><spine/></package>`),
    // Stands in for the book's text: big enough that reading the whole file would show.
    'OPS/text.xhtml': strToU8('<p>The harbor slept.</p>'.repeat(2000))
  })
}
const cbz = (info: string | null, extra: Record<string, Uint8Array> = {}) => zipSync({ 'page-001.png': new Uint8Array(64), ...(info ? { 'ComicInfo.xml': strToU8(info) } : {}), ...extra })

const TIDE = `<dc:title>The Tide Ledger</dc:title><dc:creator opf:role="aut">Mara Quill</dc:creator><dc:creator opf:role="ill">Someone Else</dc:creator><dc:language>en-GB</dc:language><dc:publisher>Saltmarsh Press</dc:publisher><dc:date>2019-05-01T00:00:00+00:00</dc:date><dc:description>A ledger of tides.</dc:description><dc:subject>Sea stories</dc:subject><dc:subject>Mystery</dc:subject><dc:identifier opf:scheme="ISBN">978-1-4028-9462-6</dc:identifier><meta name="calibre:series" content="Saltmarsh"/><meta name="calibre:series_index" content="2.0"/>`

async function bookOf(file: string) {
  const row = await File.findOne({ where: { path: file } })
  const holding = await row!.getDataValue('holdingId')
  const edition = (await Edition.findOne({ include: [{ association: 'holdings', where: { id: holding }, required: true }] }))!
  const work = (await Work.findByPk(edition.get('workId') as string))!
  const credits = await WorkContributor.findAll({ where: { workId: work.get('id') }, include: [{ model: Contributor, as: 'contributor' }], order: [['position', 'ASC']] })
  const links = await WorkSeries.findAll({ where: { workId: work.get('id') }, include: [{ model: Series, as: 'series' }] })
  return {
    id: work.get('id') as string,
    title: work.get('title') as string,
    description: work.get('description') as string | null,
    language: work.get('language') as string | null,
    edition,
    people: credits.map((c) => `${(c.get('contributor') as Contributor).get('name')} (${c.get('role')})`),
    series: links.map((l) => `${(l.get('series') as Series).get('name')} #${l.get('position') ?? ''}`)
  }
}
const touch = (file: string) => utimesSync(file, new Date(), new Date(Date.now() + 5000))

describe('details inside files', () => {
  it('reads an EPUB without loading the rest of it, and drops placeholder values', async () => {
    const file = path.join(dir, 'reader.epub')
    writeFileSync(file, epub(TIDE))
    expect(await readFileDetails(file)).toEqual({
      title: 'The Tide Ledger',
      authors: ['Mara Quill'],
      series: 'Saltmarsh',
      position: '2',
      isbn: '9781402894626',
      description: 'A ledger of tides.',
      publisher: 'Saltmarsh Press',
      language: 'en-GB',
      publishedDate: '2019-05-01',
      subjects: ['Sea stories', 'Mystery']
    })
    writeFileSync(file, epub('<dc:title>Unknown</dc:title><dc:creator>Unknown Author</dc:creator><dc:language>und</dc:language><dc:date>0101-01-01T00:00:00+00:00</dc:date>'))
    expect(await readFileDetails(file)).toBeNull()
    // EPUB 3 series, and a file that isn't a zip at all.
    writeFileSync(file, epub('<dc:title>Low Water</dc:title><meta property="belongs-to-collection" id="c1">Saltmarsh</meta><meta refines="#c1" property="group-position">3</meta>'))
    expect(await readFileDetails(file)).toEqual({ title: 'Low Water', series: 'Saltmarsh', position: '3' })
    // Fields far longer than the library can store are cut, so the book can still be added.
    writeFileSync(file, epub(`<dc:title>${'Long '.repeat(300)}</dc:title><dc:creator>${'N'.repeat(400)}</dc:creator><dc:publisher>${'P'.repeat(400)}</dc:publisher><dc:description>${'d'.repeat(90_000)}</dc:description>${Array.from({ length: 300 }, (_, i) => `<dc:subject>Tag ${i}</dc:subject>`).join('')}`))
    const long = (await readFileDetails(file))!
    expect(long.title!.length).toBeLessThanOrEqual(500)
    expect(long.authors![0]).toHaveLength(255)
    expect(long.publisher).toHaveLength(255)
    expect(long.description).toHaveLength(20_000)
    expect(long.subjects).toHaveLength(100)
    writeFileSync(file, 'not a zip')
    expect(await readFileDetails(file)).toBeNull()
    expect(peekZip(path.join(dir, 'missing.epub'), () => 1)).toBeNull()
  })

  it('reads ComicInfo.xml from a CBZ, preferring the one at the top', async () => {
    const file = path.join(dir, 'reader.cbz')
    writeFileSync(
      file,
      cbz(buildComicInfo({ Series: 'Lantern Road', Number: '007', Summary: 'The road bends.', Writer: 'Ines Vale, Tom Arden', Penciller: 'Kit Rowe', Colorist: 'Kit Rowe', Publisher: 'Small Hours', Year: 2021, Month: 3, Genre: 'Fantasy, Adventure', LanguageISO: 'en', Manga: 'YesAndRightToLeft' }), {
        'extras/ComicInfo.xml': strToU8(buildComicInfo({ Title: 'Wrong one' }))
      })
    )
    expect(await readFileDetails(file)).toEqual({
      title: 'Lantern Road #7',
      authors: ['Ines Vale', 'Tom Arden'],
      series: 'Lantern Road',
      position: '7',
      description: 'The road bends.',
      publisher: 'Small Hours',
      language: 'en',
      publishedDate: '2021-03',
      genres: ['Fantasy', 'Adventure'],
      credits: [
        { name: 'Kit Rowe', role: 'artist' },
        { name: 'Kit Rowe', role: 'colorist' }
      ],
      rightToLeft: true
    })
    writeFileSync(file, cbz(null))
    expect(await readFileDetails(file)).toBeNull()
  })
})

describe('details inside other kinds of file', () => {
  it('reads Kindle files', async () => {
    const file = path.join(dir, 'reader.azw3')
    writeFileSync(file, makeMobi({ name: 'Short name', extra: [[503, 'The Tide Ledger'], [100, 'Quill, Mara'], [100, 'Tom Arden'], [101, 'Saltmarsh Press'], [103, 'A ledger of tides.'], [104, '9781402894626'], [105, 'Sea stories; Mystery'], [106, '2019-05-01'], [113, 'B00TIDE123'], [524, 'en']] }))
    expect(await readFileDetails(file)).toEqual({
      title: 'The Tide Ledger',
      authors: ['Mara Quill', 'Tom Arden'],
      publisher: 'Saltmarsh Press',
      description: 'A ledger of tides.',
      isbn: '9781402894626',
      asin: 'B00TIDE123',
      subjects: ['Sea stories', 'Mystery'],
      publishedDate: '2019-05-01',
      language: 'en'
    })
    writeFileSync(file, makeMobi({ name: 'Only a Name', extra: [] }))
    expect(await readFileDetails(file)).toEqual({ title: 'Only a Name' })
    // Cut short in the middle of its header.
    writeFileSync(file, makeMobi({ name: 'Broken', extra: [[503, 'x'.repeat(400)]] }).subarray(0, 300))
    expect(await readFileDetails(file)).toBeNull()
  })

  it('reads a PDF only when its title and author were set on purpose', async () => {
    const { PDFDocument } = await import('@cantoo/pdf-lib')
    const file = path.join(dir, 'reader.pdf')
    const write = async (title: string, author?: string) => {
      const doc = await PDFDocument.create()
      doc.addPage([300, 400])
      doc.setTitle(title)
      if (author) doc.setAuthor(author)
      writeFileSync(file, await doc.save())
    }
    await write('The Tide Ledger', 'Mara Quill; Tom Arden')
    expect(await readFileDetails(file)).toEqual({ title: 'The Tide Ledger', authors: ['Mara Quill', 'Tom Arden'] })
    for (const [title, author] of [['The Tide Ledger', undefined], ['Microsoft Word - ledger final.doc', 'Mara Quill'], ['tide_ledger_v2', 'Mara Quill'], ['Untitled', 'Mara Quill']] as const) {
      await write(title, author)
      expect(await readFileDetails(file), title).toBeNull()
    }
    writeFileSync(file, 'not a pdf')
    expect(await readFileDetails(file)).toBeNull()
  })

  it('reads ComicInfo.xml from a CBR', async () => {
    const file = path.join(dir, 'reader.cbr')
    writeFileSync(file, rar4({ 'page1.png': new Uint8Array(64), 'ComicInfo.xml': strToU8(buildComicInfo({ Series: 'Lantern Road', Number: '7', Writer: 'Ines Vale' })) }))
    expect(await readFileDetails(file)).toEqual({ title: 'Lantern Road #7', authors: ['Ines Vale'], series: 'Lantern Road', position: '7' })
    writeFileSync(file, 'not an archive')
    await expect(readFileDetails(file).catch(() => null)).resolves.toBeNull()
  })

  it('tells one person written surname first from a list of people', () => {
    expect(peopleIn('King, Stephen')).toEqual(['Stephen King'])
    expect(peopleIn('Le Guin, Ursula K.')).toEqual(['Ursula K. Le Guin'])
    expect(peopleIn('Tolkien, J.R.R.')).toEqual(['J.R.R. Tolkien'])
    expect(peopleIn('Ines Vale, Tom Arden')).toEqual(['Ines Vale', 'Tom Arden'])
    expect(peopleIn('Ines Vale & Tom Arden; Kit Rowe')).toEqual(['Ines Vale', 'Tom Arden', 'Kit Rowe'])
    expect(peopleIn('Martin Luther King, Jr.')).toEqual(['Martin Luther King Jr.'])
    expect(peopleIn('')).toEqual([])
  })
})

describe('scans and the details inside files', () => {
  const root = path.join(dir, 'books')
  mkdirSync(path.join(root, 'downloads'), { recursive: true })
  const tide = path.join(root, 'downloads', 'tide_ledger_final.epub')
  writeFileSync(tide, epub(TIDE))
  let libraryId: string

  it('adds a new book under what its file says, not its file name', async () => {
    libraryId = (await Library.create({ name: 'Books', type: 'books', folders: [root] })).get('id') as string
    expect(await scanLibrary(sequelize, libraryId)).toMatchObject({ added: 1, updated: 0, problems: [] })
    const book = await bookOf(tide)
    expect(book).toMatchObject({ title: 'The Tide Ledger', description: 'A ledger of tides.', language: 'en-GB', people: ['Mara Quill (author)'], series: ['Saltmarsh #2'] })
    expect(book.edition.get()).toMatchObject({ publisher: 'Saltmarsh Press', releaseDate: '2019-05-01', isbn: '9781402894626' })
    const shown = await effectiveBook(book.id, [])
    expect(shown.subjects).toEqual(['Sea stories', 'Mystery'])
    expect(shown.sources.title).toBe('file')
    // Nothing changed on disk: the file is not opened again and the book stays as it is.
    expect(await scanLibrary(sequelize, libraryId)).toMatchObject({ added: 0, known: 1, updated: 0 })
  })

  it('brings in a book that was added from its name before, and follows the file when it changes', async () => {
    const old = path.join(root, 'Old Author - Old Name.epub')
    writeFileSync(old, epub('<dc:title>Placeholder</dc:title>'))
    await File.update({ detailsMtime: null, details: null }, { where: {} })
    // As an earlier version left it: named from the file, never read.
    const { addWork } = await import('../src/library/catalog.js')
    await addWork(sequelize, {
      title: 'Old Name',
      contributors: [{ name: 'Old Author', role: 'author' }],
      editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId, folder: root, files: [{ path: old, size: 1 }] }] }]
    })
    writeFileSync(old, epub('<dc:title>The Proper Name</dc:title><dc:creator>Real Author</dc:creator><dc:description>What it is about.</dc:description><meta name="calibre:series" content="Proper"/><meta name="calibre:series_index" content="1"/>'))
    expect(await scanLibrary(sequelize, libraryId)).toMatchObject({ added: 0, known: 2, updated: 1 })
    expect(await bookOf(old)).toMatchObject({ title: 'The Proper Name', description: 'What it is about.', people: ['Real Author (author)'], series: ['Proper #1'] })

    // The file is retagged outside the app: the book follows, since nobody edited it here.
    writeFileSync(old, epub('<dc:title>The Proper Name, Revised</dc:title><dc:creator>Real Author</dc:creator><meta name="calibre:series" content="Proper Things"/><meta name="calibre:series_index" content="4"/>'))
    touch(old)
    expect(await scanLibrary(sequelize, libraryId)).toMatchObject({ updated: 1 })
    expect(await bookOf(old)).toMatchObject({ title: 'The Proper Name, Revised', description: 'What it is about.', series: ['Proper Things #4'] })
  })

  it('never replaces a detail someone edited by hand, or one that no longer reads as the scan left it', async () => {
    const book = await bookOf(tide)
    await editBook(book.id, { title: 'My Own Title', authors: ['Mara Q.'] }, [])
    writeFileSync(tide, epub(TIDE.replace('The Tide Ledger', 'Tide Ledger (Retail)').replace('Mara Quill', 'QUILL, MARA').replace('A ledger of tides.', 'A new blurb.').replace('content="2.0"', 'content="5"')))
    touch(tide)
    const report = await scanLibrary(sequelize, libraryId)
    expect(report.problems).toEqual([])
    const after = await bookOf(tide)
    expect(after).toMatchObject({ title: 'My Own Title', people: ['Mara Q. (author)'] })
    // What was not edited still follows the file.
    expect(after).toMatchObject({ description: 'A new blurb.', series: ['Saltmarsh #5'] })
    // Clearing the edit goes back to what the file says now.
    expect((await editBook(book.id, { title: null }, [])).title).toBe('Tide Ledger (Retail)')

    // A book brought in some other way (an import) keeps its details when the scan first reads its file.
    const imported = path.join(root, 'imported.epub')
    writeFileSync(imported, epub('<dc:title>Embedded Title</dc:title><dc:creator>Embedded Author</dc:creator><dc:publisher>Filled In</dc:publisher>'))
    const { addWork } = await import('../src/library/catalog.js')
    await addWork(sequelize, {
      title: 'Catalogue Title',
      contributors: [{ name: 'Catalogue Author', role: 'author' }],
      editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId, folder: root, files: [{ path: imported, size: 1 }] }] }]
    })
    await scanLibrary(sequelize, libraryId)
    const kept = await bookOf(imported)
    expect(kept).toMatchObject({ title: 'Catalogue Title', people: ['Catalogue Author (author)'] })
    // Gaps are still filled.
    expect(kept.edition.get('publisher')).toBe('Filled In')
  })

  it('keeps the title a book was given when it was added, though its file is named after it', async () => {
    // Reviewed in the inbox, where the person typed a better title than the one inside the file.
    const inbox = path.join(dir, 'inbox-named')
    mkdirSync(inbox)
    writeFileSync(path.join(inbox, 'k2.epub'), epub('<dc:title>K2 retail v5</dc:title><dc:creator>Uploader</dc:creator><dc:publisher>Filled In</dc:publisher><meta name="calibre:series" content="Junk"/>'))
    const { ids } = await scanInbox(inbox)
    const { workId } = await acceptInboxItem(sequelize, ids[0], { libraryId, title: 'Kestrel Two', authors: ['Hana Moor'], series: 'Kestrel', position: '2' })
    // Downloaded because someone asked for it by this title.
    const got = path.join(root, 'Ivo Lund', 'Salt Road.epub')
    mkdirSync(path.dirname(got))
    writeFileSync(got, epub('<dc:title>salt_road_(retail)</dc:title><dc:creator>LUND I</dc:creator>'))
    const { addWork } = await import('../src/library/catalog.js')
    await addWork(sequelize, {
      title: 'Salt Road',
      contributors: [{ name: 'Ivo Lund', role: 'author' }],
      editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId, folder: path.dirname(got), files: [{ path: got, size: 1, mtime: new Date() }] }] }]
    })
    expect((await scanLibrary(sequelize, libraryId)).problems).toEqual([])
    const holding = (await Edition.findOne({ where: { workId }, include: [{ association: 'holdings', include: [{ association: 'files' }] }] }))!
    const filed = (holding.get('holdings') as { files: { path: string }[] }[])[0].files[0].path
    expect(filed).toContain('Kestrel Two')
    const book = await bookOf(filed)
    expect(book).toMatchObject({ title: 'Kestrel Two', people: ['Hana Moor (author)'], series: ['Kestrel #2'] })
    expect(book.edition.get('publisher')).toBe('Filled In')
    expect(await bookOf(got)).toMatchObject({ title: 'Salt Road', people: ['Ivo Lund (author)'] })
  })

  it('can be turned off for a library', async () => {
    const off = path.join(dir, 'off')
    mkdirSync(off)
    writeFileSync(path.join(off, 'Named By File.epub'), epub(TIDE))
    const lib = await Library.create({ name: 'Off', type: 'books', folders: [off], settings: { readDetails: false, joinBooks: false } })
    await scanLibrary(sequelize, lib.get('id') as string)
    expect((await bookOf(path.join(off, 'Named By File.epub'))).title).toBe('Named By File')
  })

  it('files comics by their ComicInfo.xml, with the people who made them', async () => {
    const comics = path.join(dir, 'comics')
    mkdirSync(path.join(comics, 'scans'), { recursive: true })
    const issue = path.join(comics, 'scans', 'lr07-digital.cbz')
    writeFileSync(issue, cbz(buildComicInfo({ Title: 'The Bend', Series: 'Lantern Road', Number: '7', Writer: 'Ines Vale', Penciller: 'Kit Rowe', Genre: 'Fantasy', Manga: 'YesAndRightToLeft' })))
    const plain = path.join(comics, 'Night Ferry (2020)', 'Night Ferry 003.cbz')
    mkdirSync(path.dirname(plain))
    writeFileSync(plain, cbz(null))
    const lib = await Library.create({ name: 'Comics', type: 'comics', folders: [comics] })
    expect(await scanLibrary(sequelize, lib.get('id') as string)).toMatchObject({ added: 2, problems: [] })
    const book = await bookOf(issue)
    expect(book).toMatchObject({ title: 'The Bend', people: ['Ines Vale (writer)', 'Kit Rowe (artist)'], series: ['Lantern Road #7'] })
    const shown = await effectiveBook(book.id, [])
    expect(shown).toMatchObject({ genres: ['Fantasy'], rightToLeft: true })
    // A comic with nothing inside still goes by its folder and file name.
    expect(await bookOf(plain)).toMatchObject({ title: 'Night Ferry 003', series: ['Night Ferry #3'] })
  })

  it('shows what the file says on the inbox review sheet', async () => {
    const inbox = path.join(dir, 'inbox')
    mkdirSync(inbox)
    writeFileSync(path.join(inbox, 'x9f3.epub'), epub(TIDE))
    const { ids } = await scanInbox(inbox)
    expect((await InboxItem.findByPk(ids[0]))!.get('detected')).toMatchObject({ title: 'The Tide Ledger', authors: ['Mara Quill'], series: 'Saltmarsh', position: '2', isbn: '9781402894626' })
  })

  it('names audiobooks from their tags, one file or many', async () => {
    const ff = tool('ffmpeg')
    if (!ff) return
    const heard = path.join(dir, 'heard')
    const track = (file: string, tags: Record<string, string>) => {
      mkdirSync(path.dirname(file), { recursive: true })
      const r = spawnSync(ff, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=22050:cl=mono', '-t', '0.3', ...Object.entries(tags).flatMap(([k, v]) => ['-metadata', `${k}=${v}`]), file])
      expect(r.status).toBe(0)
    }
    const book = { album: 'The Tide Ledger (Unabridged)', album_artist: 'Mara Quill', artist: 'Mara Quill, Jon Pell', composer: 'Jon Pell, Ada Finch', genre: 'Audiobook', series: 'Saltmarsh', 'series-part': '2', date: '2019', language: 'eng' }
    const many = path.join(heard, 'tide ledger rip')
    track(path.join(many, '01.mp3'), { ...book, title: 'Chapter 1' })
    track(path.join(many, '02.mp3'), { ...book, title: 'Chapter 2' })
    // Ogg files keep their tags with the sound.
    const one = path.join(heard, 'x', 'kestrel.opus')
    track(one, { title: 'Kestrel Two', artist: 'Moor, Hana', grouping: 'Kestrel #2' })
    // Different recordings in one folder are not a book the tags can name.
    const mixed = path.join(heard, 'Assorted Talks')
    track(path.join(mixed, 'a.mp3'), { album: 'First Talk', artist: 'One Person' })
    track(path.join(mixed, 'b.mp3'), { album: 'Second Talk', artist: 'Another Person' })
    const lib = await Library.create({ name: 'Heard', type: 'audiobooks', folders: [heard], settings: { joinBooks: false } })
    expect(await scanLibrary(sequelize, lib.get('id') as string)).toMatchObject({ added: 3, problems: [] })
    const ledger = await bookOf(path.join(many, '01.mp3'))
    expect(ledger).toMatchObject({ title: 'The Tide Ledger', language: 'en', people: ['Mara Quill (author)'], series: ['Saltmarsh #2'] })
    expect((await effectiveBook(ledger.id, [])).narrators).toEqual(['Jon Pell', 'Ada Finch'])
    expect(await bookOf(one)).toMatchObject({ title: 'Kestrel Two', people: ['Hana Moor (author)'], series: ['Kestrel #2'] })
    expect((await bookOf(path.join(mixed, 'a.mp3'))).title).toBe('Assorted Talks')
    expect(await scanLibrary(sequelize, lib.get('id') as string)).toMatchObject({ added: 0, updated: 0 })

    // One added before tags were read gets its name and narrators on the next scan.
    await File.update({ detailsMtime: null, details: null }, { where: { path: path.join(many, '01.mp3') } })
    await Work.update({ title: 'tide ledger rip' }, { where: { id: ledger.id } })
    await EditionContributor.destroy({ where: { editionId: ledger.edition.get('id') as string } })
    await MetadataValue.destroy({ where: { entityId: ledger.id } })
    expect(await scanLibrary(sequelize, lib.get('id') as string)).toMatchObject({ added: 0, updated: 1 })
    expect((await bookOf(path.join(many, '01.mp3'))).title).toBe('The Tide Ledger')
    expect((await effectiveBook(ledger.id, [])).narrators).toEqual(['Jon Pell', 'Ada Finch'])
  })
})
