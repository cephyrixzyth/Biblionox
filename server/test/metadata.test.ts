import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { strToU8, unzipSync, zipSync } from 'fflate'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { decodeEdges, probe, tool } from '../src/acquisition/media.js'
import { createApp } from '../src/app.js'
import { JobQueue } from '../src/jobs/queue.js'
import { defineMetadataJobs, WRITE_FILES_JOB } from '../src/jobs/metadata.js'
import { addWork } from '../src/library/catalog.js'
import { editBook, effectiveBook } from '../src/library/book-metadata.js'
import { kindOf, loadWork, queryFor } from '../src/library/work-query.js'
import { addEpubCover, fetchCoverImage, rewriteOpf, writeCbz, writeEpub, writeWorkFiles, type FileWriteResult } from '../src/library/write-files.js'
import { recordProvider } from '../src/library/metadata.js'
import { epubCover } from '../src/sync/covers.js'
import { parseOpf } from '../src/importers/opf.js'
import { parseComicInfo } from '../src/comics/comicinfo.js'
import { Edition, Job, Library, Series, Work, WorkSeries } from '../src/model/index.js'
import { searchCatalog } from '../src/plugins/builtin/audible-catalog.js'
import { searchAniList } from '../src/plugins/builtin/anilist.js'
import { searchMangaUpdates } from '../src/plugins/builtin/mangaupdates.js'
import { searchComicVine } from '../src/plugins/builtin/comic-vine.js'
import { similarity, score } from '../src/plugins/builtin/meta-util.js'
import { PluginHost } from '../src/plugins/host.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'
import { makeEpub } from './helpers/epub.js'
import { standIn } from './helpers/standin.js'

const sequelize = await freshDatabase()
const queue = new JobQueue({ pollMs: 20 })
const pluginDir = tempDir('meta-plugins')
const host = new PluginHost({ folder: pluginDir, builtins: [], timeoutMs: 3000 })
defineMetadataJobs(queue, host, () => ['test.books'])
const app = createApp(sequelize, { queue, plugins: host })
const dir = tempDir('meta-files')
let admin: Awaited<ReturnType<typeof userWithToken>>

function writePlugin(id: string, kinds: string[] | undefined, candidates: unknown[]) {
  const d = path.join(pluginDir, id)
  mkdirSync(d, { recursive: true })
  writeFileSync(path.join(d, 'manifest.json'), JSON.stringify({ id, name: id, version: '1.0.0', sdk: 1, provides: ['metadata-provider'], permissions: [], ...(kinds ? { metadataKinds: kinds } : {}) }))
  writeFileSync(path.join(d, 'index.js'), `export default { register(api) { api.register('metadata-provider', { async search(q) { return ${JSON.stringify(candidates)}.map((c) => ({ ...c, asked: q.kind })) } }) } }`)
}

beforeAll(async () => {
  admin = await userWithToken('meta-admin')
  writePlugin('test.books', ['book', 'audiobook'], [{ title: 'The Harbor Signal', subtitle: 'A Novel', authors: ['Ada Example'], description: 'From books.', publisher: 'Quay Press', publishedDate: '2019-04-02', subjects: ['Sea'], series: [{ name: 'Harbor', position: '2' }], isbn: '9780000000002', confidence: 0.95 }])
  writePlugin('test.audio', ['audiobook'], [{ title: 'The Harbor Signal', narrators: ['Nell Reader'], asin: 'B000TEST01', durationSec: 3600, chapters: [{ title: 'Opening', startSec: 0, durationSec: 1800 }], confidence: 0.9 }])
  writePlugin('test.manga', ['manga'], [{ title: 'Tide Runner', series: [{ name: 'Tide Runner' }], externalIds: { anilist: '123', mal: '456' }, confidence: 0.92 }])
  await host.discover()
  for (const id of ['test.books', 'test.audio', 'test.manga']) await host.enable(id, [])
})
afterAll(async () => {
  await host.close()
  await sequelize.close()
})

describe('matching helpers', () => {
  it('scores titles and authors without case, accents or articles', () => {
    expect(similarity('The Brass Horizon', 'brass horizon')).toBe(1)
    expect(similarity('Brass Horizon', 'Copper Sky')).toBe(0)
    expect(score({ title: 'Brass Horizon', author: 'Émile Zola' }, 'Brass Horizon', ['Zola, Emile'])).toBe(1)
  })
})

describe('audiobook and comic providers (against stand-ins)', () => {
  it('Audible catalogue: narrators, runtime, series and chapter times', async () => {
    const svc = await standIn((req) => {
      if (req.path === '/1.0/catalog/products')
        return {
          body: {
            products: [
              {
                asin: 'B0TEST1234',
                title: 'The Harbor Signal',
                authors: [{ name: 'Ada Example' }],
                narrators: [{ name: 'Nell Reader' }, { name: 'Sam Voice' }],
                publisher_name: 'Quay Audio',
                release_date: '2020-05-01',
                runtime_length_min: 612,
                language: 'english',
                product_images: { '500': 'https://img.example/x._SL500_.jpg' },
                series: [{ title: 'Harbor', sequence: '2' }],
                publisher_summary: '<p>Waves &amp; light.</p>'
              },
              { asin: 'B0OTHER', title: 'Something Else', authors: [{ name: 'Other Person' }] }
            ]
          }
        }
      if (req.path === '/books/B0TEST1234/chapters') return { body: { chapters: [{ title: 'Chapter 1', startOffsetMs: 0, lengthMs: 60000 }, { title: 'Chapter 2', startOffsetMs: 60000, lengthMs: 30000 }], runtimeLengthMs: 90000 } }
    })
    const found = await searchCatalog({ title: 'Harbor Signal', author: 'Ada Example', kind: 'audiobook' }, { region: 'uk' }, { catalog: svc.url, audnexus: svc.url })
    await svc.close()
    expect(svc.requests[0].query.get('title')).toBe('Harbor Signal')
    expect(svc.requests[1].query.get('region')).toBe('uk')
    expect(found[0]).toMatchObject({
      title: 'The Harbor Signal',
      asin: 'B0TEST1234',
      narrators: ['Nell Reader', 'Sam Voice'],
      durationSec: 612 * 60,
      language: 'en',
      description: 'Waves & light.',
      series: [{ name: 'Harbor', position: '2' }],
      coverUrl: 'https://img.example/x.jpg',
      chapters: [
        { title: 'Chapter 1', startSec: 0, durationSec: 60 },
        { title: 'Chapter 2', startSec: 60, durationSec: 30 }
      ]
    })
    expect(found[0].confidence).toBeGreaterThan(0.9)
    expect(found[1].confidence).toBeLessThan(0.6)
    // Not asked about anything but audiobooks.
    expect(await searchCatalog({ title: 'x', kind: 'book' }, {}, { catalog: 'http://127.0.0.1:1' })).toEqual([])
  })

  it('AniList: picks the title language, staff roles and series ids', async () => {
    const svc = await standIn((req) => {
      const body = req.json() as { variables: { search: string; adult?: boolean } }
      expect(body.variables).toEqual({ search: 'Shio no Hashiri', adult: false })
      return {
        body: {
          data: {
            Page: {
              media: [
                {
                  id: 123,
                  idMal: 456,
                  title: { romaji: 'Shio no Hashiri', english: 'Tide Runner', native: '潮の走り' },
                  description: 'A <i>fast</i> boat.',
                  startDate: { year: 2015, month: 3, day: 9 },
                  genres: ['Adventure'],
                  tags: [{ name: 'Sailing', rank: 80 }, { name: 'Twist', rank: 90, isMediaSpoiler: true }],
                  coverImage: { extraLarge: 'https://img.example/c.jpg' },
                  countryOfOrigin: 'JP',
                  staff: { edges: [{ role: 'Story & Art', node: { name: { full: 'Kai Mori' } } }, { role: 'Art', node: { name: { full: 'Rin Sato' } } }] }
                }
              ]
            }
          }
        }
      }
    })
    const [c] = await searchAniList({ series: 'Shio no Hashiri', kind: 'manga' }, { titleLanguage: 'english' }, svc.url)
    await svc.close()
    expect(c).toMatchObject({
      title: 'Tide Runner',
      authors: ['Kai Mori'],
      credits: [
        { name: 'Kai Mori', role: 'writer' },
        { name: 'Rin Sato', role: 'artist' }
      ],
      description: 'A fast boat.',
      publishedDate: '2015-03-09',
      subjects: ['Adventure', 'Sailing'],
      language: 'ja',
      rightToLeft: true,
      externalIds: { anilist: '123', mal: '456' }
    })
    expect(c.confidence).toBeGreaterThanOrEqual(0.9)
  })

  it('MangaUpdates: searches, then fills in authors for the best match', async () => {
    const svc = await standIn((req) => {
      if (req.path === '/series/search') return { body: { results: [{ record: { series_id: 77, title: 'Tide Runner', type: 'Manga', year: '2015', genres: [{ genre: 'Adventure' }] } }] } }
      if (req.path === '/series/77') return { body: { series_id: 77, title: 'Tide Runner', type: 'Manga', year: '2015', authors: [{ name: 'Kai Mori', type: 'Author' }, { name: 'Rin Sato', type: 'Artist' }], publishers: [{ publisher_name: 'Wave Books', type: 'English' }] } }
    })
    const [c] = await searchMangaUpdates({ title: 'Tide Runner', author: 'Kai Mori', kind: 'manga' }, svc.url)
    await svc.close()
    expect(c).toMatchObject({ title: 'Tide Runner', authors: ['Kai Mori'], publisher: 'Wave Books', externalIds: { mangaupdates: '77' } })
    expect(c.confidence).toBe(1)
  })

  it('Comic Vine: finds the series, then the issue, then its creators', async () => {
    const svc = await standIn((req) => {
      expect(req.query.get('api_key')).toBe('k')
      if (req.path === '/search/') return { body: { results: [{ id: 9, name: 'Night Harbor', start_year: '2021', publisher: { name: 'Lamp Comics' } }, { id: 10, name: 'Day Harbor', start_year: '1990' }] } }
      if (req.path === '/issues/') return { body: { results: req.query.get('filter') === 'volume:9,issue_number:3' ? [{ id: 333, issue_number: '3', cover_date: '2021-06-01', volume: { id: 9, name: 'Night Harbor' } }] : [] } }
      if (req.path === '/issue/4000-333/') return { body: { results: { id: 333, name: 'The Lamp', issue_number: '3', cover_date: '2021-06-01', volume: { id: 9, name: 'Night Harbor' }, person_credits: [{ name: 'Wren Writer', role: 'writer' }, { name: 'Pip Pencil', role: 'penciler, inker' }], story_arc_credits: [{ name: 'Lighthouse' }] } } }
    })
    const found = await searchComicVine({ series: 'Night Harbor', issue: '3', year: '2021', kind: 'comic' }, { apiKey: 'k' }, svc.url)
    await svc.close()
    expect(found[0]).toMatchObject({
      title: 'The Lamp',
      issueNumber: '3',
      series: [{ name: 'Night Harbor', position: '3' }],
      publisher: 'Lamp Comics',
      authors: ['Wren Writer'],
      credits: [
        { name: 'Wren Writer', role: 'writer' },
        { name: 'Pip Pencil', role: 'artist' }
      ],
      subjects: ['Lighthouse'],
      externalIds: { comicvine: '4000-333', comicvineVolume: '4050-9' }
    })
    expect(found[0].confidence).toBeGreaterThan(0.9)
    // No key: nothing asked, nothing failed.
    expect(await searchComicVine({ series: 'x', kind: 'comic' }, {}, 'http://127.0.0.1:1')).toEqual([])
  })
})

describe('matching by kind, applying and editing', () => {
  let audioWork: string
  let mangaWork: string

  beforeAll(async () => {
    const audioLib = await Library.create({ name: 'Audio', type: 'audiobooks', folders: [] })
    const mangaLib = await Library.create({ name: 'Manga', type: 'manga', folders: [] })
    audioWork = (await addWork(sequelize, { title: 'harbor signal', contributors: [{ name: 'A. Example', role: 'author' }], editions: [{ format: 'audiobook', holdings: [{ kind: 'local', libraryId: audioLib.get('id') as string }] }] })).get('id') as string
    mangaWork = (await addWork(sequelize, { title: 'Chapter 4', series: [{ name: 'Tide Runner', position: '4' }], editions: [{ format: 'comic', holdings: [{ kind: 'local', libraryId: mangaLib.get('id') as string }] }] })).get('id') as string
  })

  it('works out the kind and builds the search from the book', async () => {
    expect(kindOf(await loadWork(audioWork))).toBe('audiobook')
    const manga = await loadWork(mangaWork)
    expect(kindOf(manga)).toBe('manga')
    expect(queryFor(manga)).toMatchObject({ kind: 'manga', series: 'Tide Runner', issue: '4' })
  })

  it('asks only the providers for that kind', async () => {
    const res = await request(app).post(`/api/v2/works/${mangaWork}/metadata/search`).set(admin.auth).send({})
    expect(res.status).toBe(200)
    expect(res.body.candidates.map((c: { provider: string }) => c.provider)).toEqual(['test.manga'])
    const audio = await request(app).post(`/api/v2/works/${audioWork}/metadata/search`).set(admin.auth).send({})
    expect(audio.body.candidates.map((c: { provider: string }) => c.provider).sort()).toEqual(['test.audio', 'test.books'])
  })

  it('a match job stores every provider value and shows it in the library', async () => {
    await queue.enqueue('metadata.match-work', { workId: audioWork })
    await queue.drain()
    const work = await loadWork(audioWork)
    expect(work.get('title')).toBe('The Harbor Signal')
    expect(work.get('subtitle')).toBe('A Novel')
    expect(work.get('externalIds')).toMatchObject({ isbn: '9780000000002' })
    const m = await effectiveBook(audioWork, ['test.books'])
    expect(m).toMatchObject({ authors: ['Ada Example'], publisher: 'Quay Press', series: { name: 'Harbor', position: '2' } })
    expect(m.sources.title).toBe('provider:test.books')
    // The original title from the files is kept, so clearing everything goes back to it.
    const res = await request(app).get(`/api/v2/works/${audioWork}/metadata`).set(admin.auth)
    expect(res.body.sources.file.title).toBe('harbor signal')
    const links = await WorkSeries.findAll({ where: { workId: audioWork }, include: [{ model: Series, as: 'series' }] })
    expect(links.map((l) => [(l.get('series') as Series).get('name'), l.get('position')])).toEqual([['Harbor', '2']])
  })

  it('a hand-picked match adds narrators and the ASIN to the edition', async () => {
    const search = await request(app).post(`/api/v2/works/${audioWork}/metadata/search`).set(admin.auth).send({})
    const pick = search.body.candidates.find((c: { provider: string }) => c.provider === 'test.audio')
    const res = await request(app).post(`/api/v2/works/${audioWork}/metadata/apply`).set(admin.auth).send({ candidate: pick })
    expect(res.status).toBe(200)
    expect(res.body.effective.narrators).toEqual(['Nell Reader'])
    const edition = await Edition.findOne({ where: { workId: audioWork } })
    expect(edition!.get('asin')).toBe('B000TEST01')
    const lib = await request(app).get(`/api/v2/works/${audioWork}`).set(admin.auth)
    expect(lib.body.editions[0].contributors).toEqual([expect.objectContaining({ name: 'Nell Reader', role: 'narrator' })])
  })

  it('edits win over providers until cleared', async () => {
    let res = await request(app).patch(`/api/v2/works/${audioWork}/metadata`).set(admin.auth).send({ title: 'Harbor Signal (Unabridged)', authors: ['Ada Example', 'Bo Second'] })
    expect(res.status).toBe(200)
    expect(res.body.effective.title).toBe('Harbor Signal (Unabridged)')
    expect(res.body.effective.sources.title).toBe('user')
    expect((await Work.findByPk(audioWork))!.get('title')).toBe('Harbor Signal (Unabridged)')
    res = await request(app).patch(`/api/v2/works/${audioWork}/metadata`).set(admin.auth).send({ title: null })
    expect(res.body.effective.title).toBe('The Harbor Signal')
    expect((await request(app).patch(`/api/v2/works/${audioWork}/metadata`).set(admin.auth).send({ coverUrl: 'x' })).status).toBe(400)
    const user = await userWithToken('meta-reader', 'user')
    expect((await request(app).patch(`/api/v2/works/${audioWork}/metadata`).set(user.auth).send({ title: 'x' })).status).toBe(403)
  })

  it('manga matches put the tracker ids on the series', async () => {
    await queue.enqueue('metadata.match-work', { workId: mangaWork })
    await queue.drain()
    const series = await Series.findOne({ where: { name: 'Tide Runner' } })
    expect(series!.get('externalIds')).toMatchObject({ anilist: '123', mal: '456' })
  })
})

describe('writing details into files', () => {
  const meta = {
    title: 'Night & Day',
    subtitle: 'Stories',
    authors: ['Ada Example', 'Bo Second'],
    narrators: [],
    description: 'Two <short> tales.',
    publisher: 'Quay Press',
    publishedDate: '2019-04-02',
    language: 'en',
    subjects: ['Sea'],
    genres: ['Fiction'],
    series: { name: 'Harbor', position: '2' },
    isbn: '9780000000002',
    credits: [
      { name: 'Ada Example', role: 'writer' },
      { name: 'Pip Pencil', role: 'artist' }
    ],
    rightToLeft: false
  }

  it('rewrites the OPF of an EPUB 3, keeping its identifier and manifest', () => {
    const before = makeEpub('Old Title', undefined, true, 'Old Author')
    const after = writeEpub(before, meta)!
    const files = unzipSync(after)
    expect(Object.keys(files)[0]).toBe('mimetype')
    const opf = Buffer.from(files['OEBPS/content.opf']).toString('utf8')
    const parsed = parseOpf(opf)
    expect(parsed).toMatchObject({ title: 'Night & Day', authors: ['Ada Example', 'Bo Second'], publisher: 'Quay Press', description: 'Two <short> tales.', series: 'Harbor', seriesIndex: '2', language: 'en' })
    expect(parsed.subjects).toEqual(['Sea', 'Fiction'])
    expect(opf).toContain('urn:uuid:00000000-0000-4000-8000-000000000001')
    expect(opf).toContain('properties="cover-image"')
    expect(opf).not.toContain('Old Author')
    expect(opf.match(/belongs-to-collection/g)).toHaveLength(1)
    // A second write changes nothing.
    expect(writeEpub(after, meta)).toBeNull()
  })

  it('rewrites an EPUB 2 OPF with calibre series and role attributes', () => {
    const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf"><dc:identifier id="uid">abc</dc:identifier><dc:title>Old</dc:title><dc:creator opf:role="aut">Old Author</dc:creator><meta name="calibre:series" content="Old Series"/><meta name="cover" content="cover"/></metadata><manifest/></package>`
    const out = rewriteOpf(opf, meta)
    expect(out).toContain('<dc:creator opf:role="aut">Bo Second</dc:creator>')
    expect(out).toContain('<meta name="cover" content="cover"/>')
    expect(out).not.toContain('Old Series')
    expect(out).not.toContain('belongs-to-collection')
    expect(parseOpf(out).identifiers.isbn ?? parseOpf(out).identifiers.ISBN).toBeTruthy()
  })

  it('writes ComicInfo.xml into a CBZ, keeping fields it does not manage', () => {
    const cbz = zipSync({ '001.jpg': [new Uint8Array([1, 2, 3]), { level: 0 }], 'ComicInfo.xml': strToU8('<?xml version="1.0"?><ComicInfo><Title>Old</Title><ScanInformation>keep me</ScanInformation></ComicInfo>') })
    const out = writeCbz(cbz, { ...meta, issueNumber: '3', rightToLeft: true })!
    const info = parseComicInfo(Buffer.from(unzipSync(out)['ComicInfo.xml']).toString('utf8'))!
    expect(info).toMatchObject({ Title: 'Night & Day', Series: 'Harbor', Number: '3', Writer: 'Ada Example', Penciller: 'Pip Pencil', Year: 2019, Month: 4, Day: 2, Genre: 'Fiction', Tags: 'Sea', Manga: 'YesAndRightToLeft', ScanInformation: 'keep me' })
    expect(unzipSync(out)['001.jpg']).toEqual(new Uint8Array([1, 2, 3]))
  })

  it.skipIf(!tool('ffmpeg'))('tags an M4B and the tracks of an MP3 book through the job, without re-encoding', async () => {
    const lib = await Library.create({ name: 'Write', type: 'audiobooks', folders: [dir], settings: { writeMetadata: true } })
    const folder = path.join(dir, 'audio')
    mkdirSync(folder, { recursive: true })
    const m4b = path.join(folder, 'book.m4b')
    const mp3s = [1, 2].map((i) => path.join(folder, `part${i}.mp3`))
    const tone = ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1']
    expect(spawnSync('ffmpeg', ['-v', 'error', '-y', ...tone, '-c:a', 'aac', m4b]).status).toBe(0)
    for (const p of mp3s) expect(spawnSync('ffmpeg', ['-v', 'error', '-y', ...tone, '-c:a', 'libmp3lame', p]).status).toBe(0)
    const work = (await addWork(sequelize, {
      title: 'tone book',
      editions: [
        { format: 'audiobook', holdings: [{ kind: 'local', libraryId: lib.get('id') as string, folder, files: [{ path: m4b, size: 1 }] }] },
        { format: 'audiobook', holdings: [{ kind: 'local', libraryId: lib.get('id') as string, folder, files: mp3s.map((p, i) => ({ path: p, trackIndex: i + 1 })) }] }
      ]
    })).get('id') as string
    await editBook(work, { title: 'Tone Book', authors: ['Ada Example'], narrators: ['Nell Reader'], series: { name: 'Tones', position: '1' } }, [])
    await request(app).post(`/api/v2/works/${work}/metadata/write`).set(admin.auth).expect(202)
    await queue.drain()
    const job = await Job.findOne({ where: { type: WRITE_FILES_JOB }, order: [['createdAt', 'DESC']] })
    expect(job!.get('status')).toBe('done')
    expect((job!.get('state') as { results: FileWriteResult[] }).results.map((r) => r.outcome)).toEqual(['written', 'written', 'written'])
    const t = (await probe(m4b))!.tags
    expect(t).toMatchObject({ title: 'Tone Book', album: 'Tone Book', artist: 'Ada Example', composer: 'Nell Reader' })
    const t2 = (await probe(mp3s[1]))!.tags
    expect(t2).toMatchObject({ album: 'Tone Book', track: '2/2' })
    expect(t2.title).toBeUndefined()
    expect((await probe(m4b))!.durationSec).toBeGreaterThan(0.9)
    // Nothing changed since: the files are left alone.
    await request(app).post(`/api/v2/works/${work}/metadata/write`).set(admin.auth).expect(202)
    await queue.drain()
    const again = await Job.findOne({ where: { type: WRITE_FILES_JOB }, order: [['createdAt', 'DESC']] })
    expect((again!.get('state') as { results: FileWriteResult[] }).results.map((r) => r.outcome)).toEqual(['unchanged', 'unchanged', 'unchanged'])
    // The library asks for files to be written, so an edit queues a write.
    const res = await request(app).patch(`/api/v2/works/${work}/metadata`).set(admin.auth).send({ publisher: 'Tone House' })
    expect(res.body.writeJobId).toBeTruthy()
    await queue.drain()
    expect((await probe(m4b))!.tags.publisher).toBe('Tone House')
  })

  it('reports formats it cannot write and missing files', async () => {
    const pdf = path.join(dir, 'doc.pdf')
    writeFileSync(pdf, '%PDF-1.4')
    const work = (await addWork(sequelize, { title: 'Doc', editions: [{ format: 'ebook', holdings: [{ kind: 'local', files: [{ path: pdf }, { path: path.join(dir, 'gone.epub') }] }] }] })).get('id') as string
    const results = await writeWorkFiles(work, [])
    expect(results.map((r) => r.outcome)).toEqual(['skipped', 'failed'])
    expect(existsSync(pdf) && readFileSync(pdf, 'utf8')).toBe('%PDF-1.4')
  })

  describe('covers', () => {
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
    let asked: string[] = []
    const server = createServer((req, res) => {
      asked.push(req.url!)
      if (req.url === '/cover.png') res.writeHead(200, { 'Content-Type': 'image/png' }).end(PNG)
      else if (req.url === '/page') res.writeHead(200, { 'Content-Type': 'image/png' }).end('<html>not a picture</html>')
      else if (req.url === '/huge') res.writeHead(200, { 'Content-Type': 'image/png' }).end(Buffer.concat([PNG, Buffer.alloc(11 * 1024 * 1024)]))
      else res.writeHead(404).end()
    })
    let url = ''
    beforeAll(async () => {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    })
    afterAll(() => new Promise((resolve) => server.close(resolve)))

    const bookWith = async (title: string, format: 'ebook' | 'audiobook', files: string[], cover = `${url}/cover.png`) => {
      const id = (await addWork(sequelize, { title, editions: [{ format, holdings: [{ kind: 'local', files: files.map((p, i) => ({ path: p, trackIndex: i + 1 })) }] }] })).get('id') as string
      await recordProvider('work', id, 'test.books', 'coverUrl', cover)
      return id
    }

    it('takes only real JPEG and PNG pictures of a sensible size', async () => {
      expect(await fetchCoverImage(`${url}/cover.png`)).toMatchObject({ ext: 'png' })
      expect(await fetchCoverImage(`${url}/page`)).toBeNull()
      expect(await fetchCoverImage(`${url}/huge`)).toBeNull()
      expect(await fetchCoverImage(`${url}/gone`)).toBeNull()
      expect(await fetchCoverImage('file:///etc/passwd')).toBeNull()
      expect(await fetchCoverImage(undefined)).toBeNull()
    })

    it('gives an EPUB without a cover the one from its source, once', async () => {
      const file = path.join(dir, 'bare.epub')
      writeFileSync(file, makeEpub('Bare', undefined, false))
      const id = await bookWith('Bare', 'ebook', [file])
      expect((await writeWorkFiles(id, ['test.books'])).map((r) => r.outcome)).toEqual(['written'])
      const cover = epubCover(new Uint8Array(readFileSync(file)))!
      expect(cover.type).toBe('image/png')
      expect(Buffer.from(cover.data).equals(PNG)).toBe(true)
      const files = unzipSync(new Uint8Array(readFileSync(file)))
      expect(Object.keys(files)[0]).toBe('mimetype')
      expect(Buffer.from(files['OEBPS/content.opf']).toString('utf8')).toContain('<meta name="cover" content="bnx-cover"/>')
      asked = []
      expect((await writeWorkFiles(id, ['test.books'])).map((r) => r.outcome)).toEqual(['unchanged'])
      expect(asked).toEqual([])
    })

    it('never replaces a cover the book came with, and writes the rest when the picture is gone', async () => {
      const own = path.join(dir, 'own.epub')
      writeFileSync(own, makeEpub('Own'))
      asked = []
      await writeWorkFiles(await bookWith('Own', 'ebook', [own]), ['test.books'])
      expect(asked).toEqual([])
      expect(Object.keys(unzipSync(new Uint8Array(readFileSync(own))))).not.toContain('OEBPS/bnx-cover.png')
      const gone = path.join(dir, 'gone-cover.epub')
      writeFileSync(gone, makeEpub('Gone', undefined, false))
      expect((await writeWorkFiles(await bookWith('Gone', 'ebook', [gone], `${url}/gone`), ['test.books'])).map((r) => r.outcome)).toEqual(['written'])
      expect(epubCover(new Uint8Array(readFileSync(gone)))).toBeNull()
    })

    it('handles an EPUB 2 package with prefixed elements and a dead cover entry', () => {
      const opf = '<opf:package xmlns:opf="http://www.idpf.org/2007/opf" version="2.0"><opf:metadata><opf:meta name="cover" content="missing"/></opf:metadata><opf:manifest><opf:item id="a" href="a.html" media-type="text/html"/></opf:manifest></opf:package>'
      const epub = zipSync({ mimetype: strToU8('application/epub+zip'), 'META-INF/container.xml': strToU8('<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>'), 'book.opf': strToU8(opf) })
      const out = addEpubCover(epub, { data: new Uint8Array(PNG), ext: 'png' })!
      const after = Buffer.from(unzipSync(out)['book.opf']).toString('utf8')
      expect(after).toContain('<opf:item id="bnx-cover" href="bnx-cover.png" media-type="image/png"/>')
      expect(after).toContain('<opf:meta name="cover" content="bnx-cover"/>')
      expect(after).not.toContain('missing')
      expect(epubCover(out)?.type).toBe('image/png')
    })

    it.skipIf(!tool('ffmpeg'))('gives audio files without a picture the cover, keeping the sound and chapters', async () => {
      const folder = path.join(dir, 'audio-covers')
      mkdirSync(folder, { recursive: true })
      const files = ['a.mp3', 'b.m4b', 'c.flac'].map((n) => path.join(folder, n))
      const notes = path.join(folder, 'chapters.txt')
      writeFileSync(notes, ';FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1000\ntitle=One\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=1000\nEND=2000\ntitle=Two\n')
      for (const f of files) expect(spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-i', notes, '-map', '0:a', '-map_metadata', '1', '-map_chapters', '1', f]).status).toBe(0)
      const id = await bookWith('Tone With Cover', 'audiobook', files)
      await recordProvider('work', id, 'test.books', 'isbn', '9780000000002')
      const look = (f: string) => JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-show_chapters', '-of', 'json', f]).stdout.toString()) as { streams: { codec_type: string; disposition: { attached_pic: number } }[]; chapters: unknown[] }
      const chapters = files.map((f) => look(f).chapters.length)
      expect((await writeWorkFiles(id, ['test.books'])).map((r) => r.reason ?? r.outcome)).toEqual(['written', 'written', 'written'])
      files.forEach((f, i) => {
        const p = look(f)
        expect(p.streams.filter((x) => x.codec_type === 'video' && x.disposition.attached_pic === 1)).toHaveLength(1)
        expect(p.streams.filter((x) => x.codec_type === 'audio')).toHaveLength(1)
        expect(p.chapters).toHaveLength(chapters[i])
      })
      expect(chapters[1]).toBe(2)
      // Tags MP4 has no atom for are kept too, and the sound still decodes to the end.
      expect((await probe(files[1]))!.tags).toMatchObject({ album: 'Tone With Cover', isbn: '9780000000002' })
      expect(await decodeEdges(files[1])).toBeNull()
      expect(readdirSync(folder).filter((n) => n.startsWith('.'))).toEqual([])
      asked = []
      expect((await writeWorkFiles(id, ['test.books'])).map((r) => r.outcome)).toEqual(['unchanged', 'unchanged', 'unchanged'])
      expect(asked).toEqual([])

      // Writing new details into a file that has a cover keeps the cover, and doesn't pile up streams.
      const streams = look(files[1]).streams.length
      await recordProvider('work', id, 'test.books', 'title', 'Tone Again')
      expect((await writeWorkFiles(id, ['test.books'])).map((r) => r.reason ?? r.outcome)).toEqual(['written', 'written', 'written'])
      expect(asked).toEqual([])
      for (const f of files) expect(look(f).streams.filter((x) => x.disposition.attached_pic === 1)).toHaveLength(1)
      expect(look(files[1]).streams).toHaveLength(streams)
      expect(look(files[1]).chapters).toHaveLength(2)
    })
  })
})

