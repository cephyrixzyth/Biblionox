import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { unzipSync } from 'fflate'
import sqlite3 from 'sqlite3'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { tool } from '../src/acquisition/media.js'
import { createApp } from '../src/app.js'
import { JobQueue } from '../src/jobs/queue.js'
import { addWork } from '../src/library/catalog.js'
import { Edition, File, Holding, Library, Narration, Work } from '../src/model/index.js'
import { fieldChecksum } from '../src/reading/anki.js'
import { DictionaryShelf, candidates, setWiktionaryBase } from '../src/reading/dictionary.js'
import { chunkText, epubChapters, PAUSE_MS, skippedByDefault, xhtmlText, type Chapter } from '../src/reading/epub-text.js'
import { chosenChapters, defineNarrationJobs, planOf } from '../src/reading/narrate.js'
import { makeEpub } from './helpers/epub.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

const dir = tempDir('reading')

/** Silent 16-bit mono WAV, a tenth of a second per 10 characters. */
function wav(chars: number) {
  const rate = 8000
  const samples = Math.max(800, Math.round((chars / 10) * 0.1 * rate))
  const data = Buffer.alloc(samples * 2)
  const h = Buffer.alloc(44)
  h.write('RIFF', 0)
  h.writeUInt32LE(36 + data.length, 4)
  h.write('WAVEfmt ', 8)
  h.writeUInt32LE(16, 16)
  h.writeUInt16LE(1, 20)
  h.writeUInt16LE(1, 22)
  h.writeUInt32LE(rate, 24)
  h.writeUInt32LE(rate * 2, 28)
  h.writeUInt16LE(2, 32)
  h.writeUInt16LE(16, 34)
  h.write('data', 36)
  h.writeUInt32LE(data.length, 40)
  return Buffer.concat([h, data])
}

/** A stand-in for a speech server, a translation server and Wiktionary. */
const spoken: { input: string; voice: string; speed: number; response_format: string }[] = []
const stand = http.createServer((req, res) => {
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    if (req.url === '/v1/audio/voices') return void res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ voices: ['nova', 'echo'] }))
    if (req.url === '/v1/audio/speech') {
      const b = JSON.parse(body)
      spoken.push(b)
      return void res.writeHead(200, { 'Content-Type': 'audio/wav' }).end(wav(b.input.length))
    }
    if (req.url === '/tr/languages') return void res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify([{ code: 'es', name: 'Spanish' }]))
    if (req.url === '/tr/translate') {
      const b = JSON.parse(body)
      return void res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ translatedText: `[${b.target}] ${b.q}`, detectedLanguage: { language: 'en', confidence: 90 } }))
    }
    if (req.url === '/wikt/lantern') {
      return void res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ en: [{ partOfSpeech: 'Noun', language: 'English', definitions: [{ definition: 'A case for a <b>light</b>.' }] }] }))
    }
    res.writeHead(404).end('{}')
  })
})

/** Writes a StarDict dictionary; with dz, its .dict is dictzipped in chunks of 32 bytes. */
function writeStarDict(folder: string, name: string, entries: [string, string][], dz = false, syn: [string, number][] = []) {
  mkdirSync(folder, { recursive: true })
  const sorted = [...entries].sort(([a], [b]) => a.toLowerCase().localeCompare(b.toLowerCase()))
  const idx: Buffer[] = []
  const data: Buffer[] = []
  let offset = 0
  for (const [word, def] of sorted) {
    const d = Buffer.from(def, 'utf8')
    const pos = Buffer.alloc(8)
    pos.writeUInt32BE(offset, 0)
    pos.writeUInt32BE(d.length, 4)
    idx.push(Buffer.from(word + '\0', 'utf8'), pos)
    data.push(d)
    offset += d.length
  }
  const base = path.join(folder, name)
  writeFileSync(`${base}.ifo`, `StarDict's dict ifo file\nversion=2.4.2\nbookname=${name} test\nwordcount=${sorted.length}\nidxfilesize=${Buffer.concat(idx).length}\nsametypesequence=m\n`)
  writeFileSync(`${base}.idx`, Buffer.concat(idx))
  if (syn.length) writeFileSync(`${base}.syn`, Buffer.concat(syn.map(([w, i]) => Buffer.concat([Buffer.from(w + '\0'), Buffer.from([0, 0, 0, i])]))))
  const all = Buffer.concat(data)
  if (!dz) return writeFileSync(`${base}.dict`, all)
  const chunkLen = 32
  const chunks: Buffer[] = []
  for (let i = 0; i < all.length; i += chunkLen) chunks.push(deflateRawSync(all.subarray(i, i + chunkLen)))
  const ra = Buffer.alloc(6 + chunks.length * 2)
  ra.writeUInt16LE(1, 0)
  ra.writeUInt16LE(chunkLen, 2)
  ra.writeUInt16LE(chunks.length, 4)
  chunks.forEach((c, i) => ra.writeUInt16LE(c.length, 6 + i * 2))
  const sub = Buffer.concat([Buffer.from('RA'), Buffer.from([ra.length & 255, ra.length >> 8]), ra])
  const header = Buffer.from([0x1f, 0x8b, 8, 4, 0, 0, 0, 0, 0, 3, sub.length & 255, sub.length >> 8])
  writeFileSync(`${base}.dict.dz`, Buffer.concat([header, sub, ...chunks]))
}

let sequelize: Awaited<ReturnType<typeof freshDatabase>>
let queue: JobQueue
let app: ReturnType<typeof createApp>
let admin: Awaited<ReturnType<typeof userWithToken>>
let reader: Awaited<ReturnType<typeof userWithToken>>
let guest: Awaited<ReturnType<typeof userWithToken>>
let workId = ''
let base = ''

beforeAll(async () => {
  sequelize = await freshDatabase()
  await new Promise<void>((r) => stand.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(stand.address() as AddressInfo).port}`
  process.env.TTS_URL = `${base}/v1`
  process.env.TTS_FORMAT = 'wav'
  process.env.TTS_VOICES = 'alloy'
  process.env.TRANSLATE_URL = `${base}/tr`
  process.env.CACHE_DIR = path.join(dir, 'cache')
  setWiktionaryBase(`${base}/wikt/`)

  const dicts = path.join(dir, 'dicts')
  writeStarDict(path.join(dicts, 'english'), 'words-en', [
    ['harbor', 'A sheltered place for ships.'],
    ['run', 'To move quickly on foot.'],
    ['Quiet', 'Making little noise.'],
    ['morning', 'The early part of the day, from dawn to noon. It is long enough to cross a chunk boundary.']
  ], true, [['harbour', 0]])
  writeStarDict(path.join(dicts, 'spanish'), 'palabras-es', [['puerto', 'Lugar resguardado para barcos.']])

  queue = new JobQueue()
  defineNarrationJobs(queue, sequelize)
  app = createApp(sequelize, { queue, dictionaries: new DictionaryShelf(dicts) })
  admin = await userWithToken('admin', 'admin')
  reader = await userWithToken('reader', 'user')
  guest = await userWithToken('visitor', 'guest')

  const lib = await Library.create({ name: 'Books', type: 'books', folders: [path.join(dir, 'books')] })
  mkdirSync(path.join(dir, 'books'), { recursive: true })
  const epubPath = path.join(dir, 'books', 'harbor.epub')
  writeFileSync(epubPath, makeEpub('Harbor Lights', ['It was a quiet morning. The harbor slept! Did anyone notice?', 'The ships came home. Lanterns were lit along the quay.'], true, 'Ada Example'))
  const w = await addWork(sequelize, { title: 'Harbor Lights', language: 'en', contributors: [{ name: 'Ada Example', role: 'author' }], editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId: lib.get('id') as string, files: [{ path: epubPath }] }] }] })
  workId = (w as Work).get('id') as string
})

afterAll(async () => {
  stand.close()
  await sequelize.close()
  for (const k of ['TTS_URL', 'TTS_FORMAT', 'TTS_VOICES', 'TRANSLATE_URL', 'CACHE_DIR']) delete process.env[k]
})

describe('preferences', () => {
  it('keeps each person’s language and merges reader settings', async () => {
    expect((await request(app).get('/api/v2/me/preferences').set(reader.auth)).body).toEqual({ locale: null, reader: {}, tour: {}, layouts: {} })
    await request(app).put('/api/v2/me/preferences').set(reader.auth).send({ locale: 'es', reader: { keys: { next: ['j'] } } }).expect(200)
    const res = await request(app).put('/api/v2/me/preferences').set(reader.auth).send({ reader: { eink: true } }).expect(200)
    expect(res.body).toEqual({ locale: 'es', reader: { keys: { next: ['j'] }, eink: true }, tour: {}, layouts: {} })
    expect((await request(app).get('/api/v2/me/preferences').set(admin.auth)).body.locale).toBeNull()
    await request(app).put('/api/v2/me/preferences').set(reader.auth).send({ reader: [1] }).expect(400)
    await request(app).put('/api/v2/me/preferences').set(guest.auth).send({ locale: 'es' }).expect(403)
  })
})

describe('page layouts', () => {
  it('keeps each page by itself and refuses what is not a layout', async () => {
    const put = (body: object, who = reader) => request(app).put('/api/v2/me/preferences').set(who.auth).send(body)
    const home = { now: { order: ['recent'], hidden: ['free'] }, name: null, saved: [] }
    await put({ layouts: { home, other: { a: 1 } } }).expect(200)
    const res = await put({ layouts: { book: { now: null, name: 'Side by side', saved: [] } } }).expect(200)
    expect(res.body.layouts).toEqual({ home, book: { now: null, name: 'Side by side', saved: [] } })
    await put({ reader: { eink: false } }).expect(200)
    expect((await request(app).get('/api/v2/me/preferences').set(reader.auth)).body.layouts.home).toEqual(home)
    expect((await request(app).get('/api/v2/me/preferences').set(admin.auth)).body.layouts).toEqual({})
    await put({ layouts: [1] }).expect(400)
    await put({ layouts: { home: 'x'.repeat(61_000) } }).expect(400)
    await put({ layouts: { home } }, guest).expect(403)
  })
})

describe('walkthrough', () => {
  it('remembers which parts each person has seen, and can be turned off for everyone', async () => {
    await request(app).put('/api/v2/me/preferences').set(reader.auth).send({ tour: { user: 1 } }).expect(200)
    const res = await request(app).put('/api/v2/me/preferences').set(reader.auth).send({ tour: { admin: 1, other: 5 } }).expect(200)
    expect(res.body.tour).toEqual({ user: 1, admin: 1 })
    // Saving something else leaves it alone; 0 clears a part so it is offered again.
    await request(app).put('/api/v2/me/preferences').set(reader.auth).send({ reader: { eink: false } }).expect(200)
    expect((await request(app).put('/api/v2/me/preferences').set(reader.auth).send({ tour: { admin: 0 } })).body.tour).toEqual({ user: 1 })
    expect((await request(app).get('/api/v2/me/preferences').set(admin.auth)).body.tour).toEqual({})
    await request(app).put('/api/v2/me/preferences').set(reader.auth).send({ tour: { user: 'yes' } }).expect(400)
    await request(app).put('/api/v2/me/preferences').set(reader.auth).send({ tour: [1] }).expect(400)
    process.env.WALKTHROUGH = 'off'
    try {
      expect((await request(app).get('/api/v2/me/preferences').set(reader.auth)).body.tour).toBeNull()
    } finally {
      delete process.env.WALKTHROUGH
    }
  })
})

describe('fonts', () => {
  it('stores a person’s fonts, checks the file and serves it back only to them', async () => {
    const font = Buffer.concat([Buffer.from('wOF2'), Buffer.alloc(200, 7)])
    const up = await request(app).post('/api/v2/fonts?family=Reading%20Face').set(reader.auth).set('Content-Type', 'font/woff2').send(font).expect(201)
    expect(up.body).toMatchObject({ family: 'Reading Face', format: 'woff2', size: 204 })
    await request(app).post('/api/v2/fonts?family=Bad').set(reader.auth).set('Content-Type', 'application/octet-stream').send(Buffer.from('not a font')).expect(400)
    const list = await request(app).get('/api/v2/fonts').set(reader.auth).expect(200)
    expect(list.body.fonts.map((f: { family: string }) => f.family)).toEqual(['Reading Face'])
    const file = await request(app).get(`/api/v2/fonts/${up.body.id}/file`).set(reader.auth).buffer(true).parse((res, cb) => {
      const parts: Buffer[] = []
      res.on('data', (d: Buffer) => parts.push(d))
      res.on('end', () => cb(null, Buffer.concat(parts)))
    })
    expect(file.headers['content-type']).toBe('font/woff2')
    expect(Buffer.compare(file.body as Buffer, font)).toBe(0)
    await request(app).get(`/api/v2/fonts/${up.body.id}/file`).set(admin.auth).expect(404)
    await request(app).delete(`/api/v2/fonts/${up.body.id}`).set(reader.auth).expect(204)
    expect((await request(app).get('/api/v2/fonts').set(reader.auth)).body.fonts).toEqual([])
  })
})

describe('dictionary', () => {
  it('finds words in StarDict files, plain and dictzipped, with simple word forms and synonyms', async () => {
    const res = await request(app).get('/api/v2/dictionary?word=Harbor,&lang=en').set(reader.auth).expect(200)
    expect(res.body.entries).toEqual([{ dictionary: 'words-en test', word: 'harbor', kind: 'text', definition: 'A sheltered place for ships.' }])
    // Crosses a 32-byte chunk of the dictzip file.
    expect((await request(app).get('/api/v2/dictionary?word=morning').set(reader.auth)).body.entries[0].definition).toMatch(/^The early part of the day.*boundary\.$/)
    expect((await request(app).get('/api/v2/dictionary?word=running').set(reader.auth)).body.entries[0].word).toBe('run')
    expect((await request(app).get('/api/v2/dictionary?word=quiet').set(reader.auth)).body.entries[0].word).toBe('Quiet')
    expect((await request(app).get('/api/v2/dictionary?word=harbour').set(reader.auth)).body.entries[0].word).toBe('harbor')
    expect((await request(app).get('/api/v2/dictionary?word=puerto&lang=es').set(reader.auth)).body.entries[0].dictionary).toBe('palabras-es test')
    expect(candidates('ships’', 'en')).toContain('ship')
  })

  it('asks Wiktionary only when switched on', async () => {
    expect((await request(app).get('/api/v2/dictionary?word=lantern').set(reader.auth)).body.entries).toEqual([])
    process.env.DICTIONARY_ONLINE = 'on'
    try {
      const res = await request(app).get('/api/v2/dictionary?word=lanterns&lang=en').set(reader.auth).expect(200)
      expect(res.body.online).toBe(true)
      expect(res.body.entries[0]).toMatchObject({ dictionary: 'Wiktionary', word: 'lantern', kind: 'html' })
      expect(res.body.entries[0].definition).toContain('A case for a <b>light</b>.')
    } finally {
      delete process.env.DICTIONARY_ONLINE
    }
  })

  it('lists what the server offers', async () => {
    const res = await request(app).get('/api/v2/reading/features').set(reader.auth).expect(200)
    expect(res.body.dictionaries.map((d: { name: string; language: string }) => [d.name, d.language])).toEqual([
      ['words-en test', 'en'],
      ['palabras-es test', 'es']
    ])
    expect(res.body.translate).toEqual({ languages: [{ code: 'es', name: 'Spanish' }] })
    expect(res.body.speech).toEqual({ voices: ['nova', 'echo'] })
  })
})

describe('translation and speech', () => {
  it('translates through the configured server', async () => {
    const res = await request(app).post('/api/v2/translate').set(reader.auth).send({ text: 'The harbor slept.', target: 'es' }).expect(200)
    expect(res.body).toEqual({ text: '[es] The harbor slept.', detected: 'en' })
    await request(app).post('/api/v2/translate').set(reader.auth).send({ text: 'x', target: 'not a language' }).expect(400)
  })

  it('speaks text with a server voice', async () => {
    const res = await request(app).post('/api/v2/speech').set(reader.auth).send({ text: 'Hello there.', voice: 'echo', speed: 1.2 }).expect(200)
    expect(res.headers['content-type']).toBe('audio/wav')
    expect(spoken.at(-1)).toMatchObject({ input: 'Hello there.', voice: 'echo', speed: 1.2, response_format: 'wav' })
    await request(app).post('/api/v2/speech').set(guest.auth).send({ text: 'Hi' }).expect(403)
  })
})

describe('vocabulary', () => {
  it('saves words once per language, tracks how well they are known and exports them', async () => {
    const first = await request(app).post('/api/v2/vocabulary').set(reader.auth).send({ word: 'Harbor', context: 'The harbor slept!', definition: 'A sheltered place for ships.', workId, locator: 'epubcfi(/6/4)' }).expect(201)
    expect(first.body).toMatchObject({ word: 'Harbor', language: 'en', state: 'new', workTitle: 'Harbor Lights', lookups: 1 })
    const again = await request(app).post('/api/v2/vocabulary').set(reader.auth).send({ word: 'harbor', context: 'Ships came into the harbor.', workId }).expect(200)
    expect(again.body).toMatchObject({ id: first.body.id, lookups: 2, context: 'Ships came into the harbor.', definition: 'A sheltered place for ships.' })
    await request(app).post('/api/v2/vocabulary').set(reader.auth).send({ word: 'quay', definition: 'A platform\nby the water', context: 'Lit along the quay.', workId }).expect(201)
    await request(app).post('/api/v2/vocabulary').set(admin.auth).send({ word: 'secret' }).expect(201)
    await request(app).patch(`/api/v2/vocabulary/${first.body.id}`).set(reader.auth).send({ state: 'known' }).expect(200)
    await request(app).patch(`/api/v2/vocabulary/${first.body.id}`).set(reader.auth).send({ state: 'mastered' }).expect(400)
    await request(app).patch(`/api/v2/vocabulary/${first.body.id}`).set(admin.auth).send({ state: 'new' }).expect(404)

    const mine = await request(app).get('/api/v2/vocabulary').set(reader.auth).expect(200)
    expect(mine.body.words.map((w: { word: string }) => w.word).sort()).toEqual(['harbor', 'quay'])
    expect((await request(app).get('/api/v2/vocabulary?state=known').set(reader.auth)).body.words).toHaveLength(1)
    expect((await request(app).get('/api/v2/vocabulary?q=QUA').set(reader.auth)).body.words).toHaveLength(1)

    const csv = await request(app).get('/api/v2/vocabulary/export?format=csv').set(reader.auth).expect(200)
    expect(csv.text.split('\r\n')[0]).toBe('word,language,state,definition,context,book,note,lookups,saved')
    expect(csv.text).toContain('"A platform\nby the water"')
    const tsv = await request(app).get('/api/v2/vocabulary/export?format=tsv&state=new,learning').set(reader.auth).expect(200)
    expect(tsv.text.split('\n').slice(0, 4)).toEqual(['#separator:tab', '#html:true', '#columns:Word\tDefinition\tContext\tBook\tLanguage\tTags', '#tags column:6'])
    expect(tsv.text).toContain('quay\tA platform<br>by the water\tLit along the quay.\tHarbor Lights\ten\tbiblionox new Harbor_Lights')
    expect(tsv.text).not.toContain('harbor\t')
  })

  it('builds an Anki deck package Anki can open', async () => {
    const res = await request(app)
      .get('/api/v2/vocabulary/export?format=apkg&deck=Harbor%20words')
      .set(reader.auth)
      .buffer(true)
      .parse((r, cb) => {
        const parts: Buffer[] = []
        r.on('data', (d: Buffer) => parts.push(d))
        r.on('end', () => cb(null, Buffer.concat(parts)))
      })
      .expect(200)
    const files = unzipSync(new Uint8Array(res.body as Buffer))
    expect(Object.keys(files).sort()).toEqual(['collection.anki2', 'media'])
    const db = path.join(dir, 'deck.anki2')
    writeFileSync(db, files['collection.anki2'])
    const conn = new sqlite3.Database(db)
    const all = <T,>(sql: string) => new Promise<T[]>((resolve, reject) => conn.all(sql, (err, rows) => (err ? reject(err) : resolve(rows as T[]))))
    const [col] = await all<{ ver: number; models: string; decks: string }>('SELECT ver, models, decks FROM col')
    expect(col.ver).toBe(11)
    const model = Object.values(JSON.parse(col.models))[0] as { flds: { name: string }[]; tmpls: { qfmt: string }[]; did: number }
    expect(model.flds.map((f) => f.name)).toEqual(['Word', 'Definition', 'Context', 'Book', 'Language'])
    expect((JSON.parse(col.decks) as Record<string, { name: string }>)[String(model.did)].name).toBe('Harbor words')
    const notes = await all<{ flds: string; sfld: string; csum: number; mid: number }>('SELECT flds, sfld, csum, mid FROM notes ORDER BY id')
    expect(notes.map((n) => n.sfld)).toEqual(['harbor', 'quay'])
    expect(notes[1].flds.split('\x1f')).toEqual(['quay', 'A platform<br>by the water', 'Lit along the quay.', 'Harbor Lights', 'en'])
    expect(notes[0].csum).toBe(fieldChecksum('harbor'))
    const cards = await all<{ nid: number; did: number }>('SELECT nid, did FROM cards')
    expect(cards).toHaveLength(2)
    expect(cards.every((c) => c.did === model.did)).toBe(true)
    await new Promise((r) => conn.close(r))
  })
})

describe('ebook text for read-aloud', () => {
  it('reads chapters in order without notes markup, and splits them at sentence ends', () => {
    const chapters = epubChapters(path.join(dir, 'books', 'harbor.epub'))
    expect(chapters.map((c) => c.title)).toEqual(['Chapter 1', 'Chapter 2'])
    expect(chapters[0].text).toBe('Chapter 1\nIt was a quiet morning. The harbor slept! Did anyone notice?')
    expect(xhtmlText('<body><p>One<a epub:type="noteref" href="#n1">1</a> two &amp; three&#8230;</p><aside epub:type="footnote" id="n1">A note.</aside></body>').text).toBe('One two & three…')
    expect(chunkText('First sentence here. Second one is here. Third.', 'en', 25)).toEqual(['First sentence here.', 'Second one is here.', 'Third.'])
    expect(chunkText('a '.repeat(40).trim(), 'en', 30).every((c) => c.length <= 30)).toBe(true)
  })
})

describe('cleaning a page for listening', () => {
  const page = (body: string) => `<html><body>${body}</body></html>`

  it('drops page numbers and note markers, keeping powers', () => {
    const { text } = xhtmlText(page('<h1>7</h1><p>The tide<sup>3</sup> rose <span epub:type="pagebreak" id="p9"/>over 10<sup>2</sup> steps.<span class="pagenum">44</span></p><p>45</p>'), 'en')
    expect(text).toBe('7\nThe tide rose over 102 steps.')
  })

  it('says a table or a picture briefly, or not at all', () => {
    const body = '<table><caption>Tides in May</caption><tr><td>4.1</td></tr></table><table><tr><td>4.2</td></tr></table><img alt="A boat at low water"/><img alt="img_004.jpg"/><img alt=""/>'
    expect(xhtmlText(page(body), 'en').text).toBe('Table: Tides in May.\nA table is left out.\nPicture: A boat at low water.')
    expect(xhtmlText(page(body), 'nl').text).toBe('')
    expect(xhtmlText(page('<table role="presentation"><tr><td>A verse.</td></tr></table>'), 'en').text).toBe('A verse.')
  })
})

describe('choosing what a narration reads', () => {
  const page = (title: string, text: string, skip = false): Chapter => ({ title, text, headings: [title], skip })

  it('leaves front matter and reference lists unticked, by name or by kind', () => {
    for (const title of ['Copyright', 'Contents', 'About the Author', 'Bibliography', 'Notes', 'Índice', 'Agradecimientos']) expect(skippedByDefault(title, '')).toBe(true)
    for (const title of ['Prologue', 'Introduction', 'Chapter 1', 'Notes from the Underground', 'Preface']) expect(skippedByDefault(title, '')).toBe(false)
    expect(skippedByDefault('Sources', 'backmatter bibliography')).toBe(true)
    expect(skippedByDefault('One', 'bodymatter chapter')).toBe(false)
  })

  it('reads what was picked, or else all but the skipped parts', () => {
    const book = [page('Copyright', 'All rights reserved.', true), page('One', 'A.'), page('Two', 'B.')]
    expect(chosenChapters(book, null).map((c) => c.title)).toEqual(['One', 'Two'])
    expect(chosenChapters(book, [0, 2]).map((c) => c.title)).toEqual(['Copyright', 'Two'])
    expect(chosenChapters([book[0]], null)).toHaveLength(1)
  })

  it('puts a longer quiet after headings, paragraphs and chapters, and none at the very end', () => {
    const long = 'The harbor slept while the tide came in slowly over the stones and the lanterns burned.'
    const plan = planOf([page('One', `One\n${long}\n“Yes.”\n“No.”`), page('Two', `Two\n${long}`)], 'en')
    expect(plan.chapters[0].pieces).toEqual([
      { text: 'One', pause: PAUSE_MS.heading },
      { text: long, pause: PAUSE_MS.paragraph },
      { text: '“Yes.”\n“No.”', pause: PAUSE_MS.chapter }
    ])
    expect(plan.chapters[1].pieces.at(-1)!.pause).toBe(0)
    expect(plan.total).toBe(5)
  })

  it('lists the chapters with a sample to try a voice on, to members only', async () => {
    const res = await request(app).get(`/api/v2/works/${workId}/narrations/chapters`).set(reader.auth).expect(200)
    expect(res.body.chapters.map((c: { selected: boolean }) => c.selected)).toEqual([true, true])
    expect(res.body.chapters[0].characters).toBeGreaterThan(40)
    expect(res.body.sample).toContain('quiet morning')
    await request(app).get(`/api/v2/works/${workId}/narrations/chapters`).set(guest.auth).expect(403)
    await request(app).post(`/api/v2/works/${workId}/narrations`).set(reader.auth).send({ chapters: [] }).expect(400)
  })
})

describe('voices for characters', () => {
  it('are kept with the narration, without what makes no sense', async () => {
    const people = await request(app).get(`/api/v2/works/${workId}/narrations/speakers`).set(reader.auth).expect(200)
    expect(people.body).toEqual({ people: [] })
    await request(app).get(`/api/v2/works/${workId}/narrations/speakers`).set(guest.auth).expect(403)
    const voices = { people: [{ name: 'Ann', voice: 'nova' }, { name: 'Bo', voice: '' }, null, { voice: 'echo' }], others: 'onyx', extra: 1 }
    const made = await request(app).post(`/api/v2/works/${workId}/narrations`).set(reader.auth).send({ voices }).expect(202)
    expect(made.body.voices).toEqual({ people: [{ name: 'Ann', voice: 'nova' }], others: 'onyx' })
    await request(app).delete(`/api/v2/narrations/${made.body.id}`).set(reader.auth).expect(204)
  })
})

describe.runIf(!!tool('ffmpeg'))('audiobooks from an ebook', () => {
  it('speaks the book piece by piece, joins it with chapters and adds it as an audiobook', async () => {
    const list = await request(app).get(`/api/v2/works/${workId}/narrations`).set(reader.auth).expect(200)
    expect(list.body.configured).toBe(true)
    expect(list.body.epubFiles).toHaveLength(1)
    await request(app).post(`/api/v2/works/${workId}/narrations`).set(guest.auth).send({}).expect(403)
    const started = await request(app).post(`/api/v2/works/${workId}/narrations`).set(reader.auth).send({ voice: 'nova', speed: 1.1 }).expect(202)
    expect(started.body).toMatchObject({ state: 'queued', voice: 'nova', speed: 1.1 })
    await request(app).post(`/api/v2/works/${workId}/narrations`).set(reader.auth).send({}).expect(409)
    const before = spoken.length
    await queue.drain()
    // Each chapter's heading and its paragraph.
    expect(spoken.length - before).toBe(4)
    expect(spoken.slice(before).map((s) => s.voice)).toEqual(['nova', 'nova', 'nova', 'nova'])

    const done = (await request(app).get(`/api/v2/works/${workId}/narrations`).set(reader.auth)).body.narrations[0]
    expect(done).toMatchObject({ state: 'ready', progress: 1, error: null })
    const holding = await Holding.findByPk(done.holdingId, { include: [{ model: Edition, as: 'edition' }, { model: File, as: 'files' }] })
    expect((holding!.get('edition') as Edition).get('format')).toBe('audiobook')
    const file = (holding!.get('files') as File[])[0]
    expect(path.basename(file.get('path') as string)).toBe('Harbor Lights (read aloud).m4b')
    expect(existsSync(file.get('path') as string)).toBe(true)
    expect(file.get('durationSec')).toBeGreaterThan(0.5)
    expect(readFileSync(file.get('path') as string).subarray(4, 8).toString()).toBe('ftyp')
    // Working files are cleared once the audiobook is in the library.
    expect(existsSync(path.join(dir, 'cache', 'narrations', done.id))).toBe(false)

    await request(app).delete(`/api/v2/narrations/${done.id}`).set(reader.auth).expect(204)
    expect(await Narration.count()).toBe(0)
    expect(existsSync(file.get('path') as string)).toBe(true)
  })
})

