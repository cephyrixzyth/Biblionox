import { writeFileSync } from 'node:fs'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.js'
import { JobQueue } from '../src/jobs/queue.js'
import { addWork } from '../src/library/catalog.js'
import { Annotation, BookText, BookTextFile, File, Job, Library, ReadingShelf, Work } from '../src/model/index.js'
import { defineSearchJobs, filesToIndex, SEARCH_INDEX_JOB } from '../src/search/indexer.js'
import { epubSections, htmlToText, normalise, queryTerms, snippet, toPassages } from '../src/search/text.js'
import { makeEpub } from './helpers/epub.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

const sequelize = await freshDatabase()
const queue = new JobQueue({ concurrency: 1 })
defineSearchJobs(queue, sequelize, { reschedule: false })
const app = createApp(sequelize, { queue })
const dir = tempDir('search')
const ids: Record<string, string> = {}
let admin: { auth: Record<string, string>; id: string }
let reader: { auth: Record<string, string>; id: string }

async function book(title: string, file: string, extra: object = {}) {
  const lib = await Library.findOne()
  const w = await addWork(sequelize, {
    title,
    ...extra,
    editions: [{ format: 'ebook', isbn: (extra as { isbn?: string }).isbn, holdings: [{ kind: 'local', libraryId: lib!.get('id') as string, files: [{ path: file }] }] }]
  })
  ids[title] = (w as Work).get('id') as string
}

async function indexAll() {
  await queue.enqueue(SEARCH_INDEX_JOB, {})
  await queue.drain()
}

beforeAll(async () => {
  await Library.create({ name: 'Books', type: 'books', folders: [dir] })
  admin = await userWithToken('admin', 'admin')
  reader = await userWithToken('reader', 'user')
  const harbor = path.join(dir, 'harbor.epub')
  writeFileSync(
    harbor,
    makeEpub('The Harbor Lights', [
      'The lighthouse keeper counted the ships. A café stood by the pier, where Élodie poured coffee every morning.',
      'Far inland, the orchard bloomed. Nobody mentioned the lighthouse again until winter.'
    ])
  )
  await book('The Harbor Lights', harbor, { contributors: [{ name: 'Mara Quill', role: 'author' }], series: [{ name: 'Coastline', position: '1' }], isbn: '9780000000017' })
  const notes = path.join(dir, 'notes.txt')
  writeFileSync(notes, 'Plain notes about tidal pools and the lighthouse of the north.')
  await book('Tidal Notes', notes)
  await book('Orbit Manual', path.join(dir, 'missing.epub'), { contributors: [{ name: 'Sam Orbit', role: 'author' }] })
  await Annotation.create({ userId: reader.id, workId: ids['The Harbor Lights'], kind: 'highlight', text: 'counted the ships', note: 'a lovely line', source: 'web', externalKey: 'k1', bookTitle: 'The Harbor Lights' })
  await Annotation.create({ userId: admin.id, workId: ids['The Harbor Lights'], kind: 'highlight', text: 'ships for the admin', source: 'web', externalKey: 'k2' })
  await ReadingShelf.create({ userId: reader.id, name: 'Lighthouse reads', kind: 'manual' })
  await indexAll()
})
afterAll(() => sequelize.close())

const search = (q: string, auth = reader.auth) => request(app).get(`/api/v2/search?q=${encodeURIComponent(q)}`).set(auth)

describe('text helpers', () => {
  it('folds case and accents', () => {
    expect(normalise('  Élodie’s  CAFÉ ')).toBe("elodie's cafe")
  })
  it('reads EPUB sections in spine order with their headings', () => {
    const s = epubSections(makeEpub('X', ['First &amp; foremost.', 'Second part.']))
    expect(s.map((x) => x.chapter)).toEqual(['Chapter 1', 'Chapter 2'])
    expect(s[0].text).toContain('First & foremost.')
    expect(s[0].href).toBe('text/c0.xhtml')
  })
  it('drops scripts and styles and keeps paragraphs', () => {
    expect(htmlToText('<style>p{}</style><p>One</p><script>x()</script><p>Two&#8217;s</p>').text).toBe('One\nTwo’s')
  })
  it('splits long text into passages at sentence ends', () => {
    const text = Array.from({ length: 60 }, (_, i) => `Sentence number ${i} is here.`).join(' ')
    const p = toPassages([{ href: null, chapter: null, text }], 300)
    expect(p.length).toBeGreaterThan(3)
    expect(p.every((x) => x.text.endsWith('.'))).toBe(true)
    expect(p.map((x) => x.text).join(' ')).toBe(text)
  })
  it('marks the match in a snippet, even after accented letters', () => {
    const s = snippet('Où est le café? Élodie poured coffee.', ['poured'])
    expect(s.match).toBe('poured')
    expect(s.before.endsWith('Élodie ')).toBe(true)
  })
  it('keeps quoted phrases together', () => {
    expect(queryTerms('"the orchard" bloomed x')).toEqual(['the orchard', 'bloomed'])
  })
})

describe('indexing', () => {
  it('reads EPUB and plain text, and records files it could not read', async () => {
    expect(await BookTextFile.count({ where: { status: 'done' } })).toBe(2)
    expect(await BookTextFile.count({ where: { status: 'failed' } })).toBe(1)
    expect(await BookText.count()).toBeGreaterThanOrEqual(3)
    // Nothing is left to do until a file changes.
    expect(await filesToIndex(10)).toHaveLength(0)
  })

  it('reads a file again when it changes', async () => {
    const f = await File.findOne({ where: { path: path.join(dir, 'notes.txt') } })
    writeFileSync(f!.get('path') as string, 'Rewritten notes about kelp forests.')
    f!.set({ size: 35, mtime: new Date() })
    await f!.save()
    expect(await filesToIndex(10)).toHaveLength(1)
    await indexAll()
    expect((await search('kelp')).body.inside).toHaveLength(1)
    expect((await search('tidal pools')).body.inside).toHaveLength(0)
  })
})

describe('GET /api/v2/search', () => {
  it('needs a session', async () => {
    expect((await request(app).get('/api/v2/search?q=x')).status).toBe(401)
  })

  it('finds books by title, author, series and ISBN', async () => {
    expect((await search('harbor')).body.works.map((w: { title: string }) => w.title)).toEqual(['The Harbor Lights'])
    expect((await search('quill')).body.works.map((w: { title: string }) => w.title)).toEqual(['The Harbor Lights'])
    expect((await search('coastline')).body.works.map((w: { title: string }) => w.title)).toEqual(['The Harbor Lights'])
    expect((await search('978-0000000017')).body.works.map((w: { title: string }) => w.title)).toEqual(['The Harbor Lights'])
    // Every word must match somewhere.
    expect((await search('harbor orbit')).body.works).toHaveLength(0)
  })

  it('finds people and series', async () => {
    const body = (await search('orbit')).body
    expect(body.authors.map((a: { name: string }) => a.name)).toEqual(['Sam Orbit'])
    expect((await search('coast')).body.series).toEqual([expect.objectContaining({ name: 'Coastline', books: 1 })])
  })

  it('finds words inside books, ignoring case and accents, with a snippet and where to open', async () => {
    const body = (await search('ELODIE cafe')).body
    expect(body.inside).toHaveLength(1)
    const hit = body.inside[0]
    expect(hit).toMatchObject({ workId: ids['The Harbor Lights'], title: 'The Harbor Lights', href: 'text/c0.xhtml', chapter: 'Chapter 1' })
    expect(hit.holdingId).toBeTruthy()
    // The first of the words in the passage is marked.
    expect(hit.snippet.match).toBe('café')
    expect(hit.snippet.after).toContain('Élodie')
  })

  it('shows a few passages per book', async () => {
    const body = (await search('lighthouse')).body
    expect(body.inside.filter((h: { workId: string }) => h.workId === ids['The Harbor Lights'])).toHaveLength(2)
  })

  it('finds only your own highlights and shelves', async () => {
    const body = (await search('ships')).body
    expect(body.highlights.map((h: { text: string }) => h.text)).toEqual(['counted the ships'])
    expect((await search('lovely')).body.highlights).toHaveLength(1)
    expect((await search('lighthouse')).body.shelves.map((s: { name: string }) => s.name)).toEqual(['Lighthouse reads'])
    expect((await search('lighthouse', admin.auth)).body.shelves).toHaveLength(0)
  })

  it('can search inside one book', async () => {
    const res = await request(app).get(`/api/v2/search/inside/${ids['The Harbor Lights']}?q=lighthouse`).set(reader.auth)
    expect(res.body.hits.map((h: { chapter: string }) => h.chapter)).toEqual(['Chapter 1', 'Chapter 2'])
  })

  it('returns nothing for a query too short to search', async () => {
    const body = (await search('a')).body
    expect(body.works).toEqual([])
    expect(body.terms).toEqual([])
  })
})

describe('index settings', () => {
  it('are for admins', async () => {
    expect((await request(app).get('/api/v2/search/status').set(reader.auth)).status).toBe(403)
    const res = await request(app).get('/api/v2/search/status').set(admin.auth)
    expect(res.body).toMatchObject({ enabled: true, books: 2, failed: 1 })
    expect(res.body.problems[0].error).toMatch(/ENOENT|no such file/)
  })

  it('switching full text off drops the text and stops inside search', async () => {
    await request(app).put('/api/v2/search/status').set(admin.auth).send({ enabled: false }).expect(200)
    expect(await BookText.count()).toBe(0)
    const body = (await search('lighthouse')).body
    expect(body.fullText).toBe(false)
    expect(body.inside).toEqual([])
    await request(app).put('/api/v2/search/status').set(admin.auth).send({ enabled: true }).expect(200)
    await queue.drain()
    expect((await search('lighthouse')).body.inside.length).toBeGreaterThan(0)
  })
})

describe('awkward files', () => {
  const textOf = async (title: string) => (await BookText.findAll({ where: { workId: ids[title] }, order: [['seq', 'ASC']] })).map((t) => t.get('text')).join('\n')
  it('reads UTF-16 text, as Windows Notepad used to save it', async () => {
    const le = Buffer.from('\ufeffA platypus walked in. Élodie laughed.', 'utf16le')
    writeFileSync(path.join(dir, 'utf16le.txt'), le)
    writeFileSync(path.join(dir, 'utf16be.txt'), Buffer.from(le).swap16())
    await book('Little Endian', path.join(dir, 'utf16le.txt'))
    await book('Big Endian', path.join(dir, 'utf16be.txt'))
    await indexAll()
    expect(await textOf('Little Endian')).toBe('A platypus walked in. Élodie laughed.')
    expect(await textOf('Big Endian')).toBe('A platypus walked in. Élodie laughed.')
  })
  it('leaves out characters a database cannot store', async () => {
    writeFileSync(path.join(dir, 'nul.txt'), 'before\0 and\x01 after\nnext\tline')
    await book('Nul Bytes', path.join(dir, 'nul.txt'))
    await indexAll()
    expect(await textOf('Nul Bytes')).toBe('before and after\nnext\tline')
    expect(toPassages([{ href: 'a\0b', chapter: 'One\0', text: 'x\ud800y' }])).toEqual([{ href: 'ab', chapter: 'One', text: 'xy', seq: 0 }])
  })
  it('records a file it cannot store and carries on with the rest', async () => {
    for (const n of ['Stuck One', 'Stuck Two']) {
      writeFileSync(path.join(dir, `${n}.txt`), `${n} has words.`)
      await book(n, path.join(dir, `${n}.txt`))
    }
    const spy = vi.spyOn(BookText, 'bulkCreate').mockRejectedValueOnce(new Error('unrecognized token'))
    try {
      await indexAll()
    } finally {
      spy.mockRestore()
    }
    const rows = await BookTextFile.findAll({ where: { workId: [ids['Stuck One'], ids['Stuck Two']] } })
    expect(rows.map((r) => r.get('status')).sort()).toEqual(['done', 'failed'])
    expect(rows.find((r) => r.get('status') === 'failed')!.get('error')).toContain('unrecognized token')
    expect((await filesToIndex(10)).length).toBe(0)
  })
  it('waits before trying again when a whole run fails', async () => {
    const q = new JobQueue({ concurrency: 1 })
    defineSearchJobs(q, sequelize)
    const spy = vi.spyOn(File, 'findAll').mockRejectedValueOnce(new Error('database is locked'))
    try {
      await q.enqueue(SEARCH_INDEX_JOB, {})
      await q.drain()
    } finally {
      spy.mockRestore()
    }
    const next = await Job.findOne({ where: { type: SEARCH_INDEX_JOB, status: 'queued' } })
    const wait = new Date(next!.get('runAfter') as Date).getTime() - Date.now()
    await next!.destroy()
    expect(wait).toBeGreaterThan(60_000)
    expect(wait).toBeLessThan(3_600_000)
  })
})
