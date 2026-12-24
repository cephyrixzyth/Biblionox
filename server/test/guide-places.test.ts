import type { AlignResult, SyncMapSentence } from '@biblionox/sdk'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { JobQueue } from '../src/jobs/queue.js'
import { addWork } from '../src/library/catalog.js'
import { BookText, BookTextFile, File, Library, ReadAlong } from '../src/model/index.js'
import { audioFilesOf, encodePayload, inputKeyFor } from '../src/readalong/store.js'
import { aiConfig, type AiConfig } from '../src/reading/ai.js'
import { defineGuideJobs } from '../src/reading/guide.js'
import { filesToIndex, indexFile } from '../src/search/indexer.js'
import { makeEpub } from './helpers/epub.js'
import { makePdf } from './helpers/pdf.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

const dir = tempDir('guide-places')

// Six chapters (or pages); each names its own person and its own secret, so a leak from a later one shows.
const PEOPLE = ['Ada', 'Bram', 'Cleo', 'Dov', 'Esme', 'Finn']
const sentences = (i: number) => Array.from({ length: 12 }, (_, k) => `${PEOPLE[i]} walked the harbor wall in chapter ${i + 1}, sentence ${k + 1}, guarding secret-${i + 1}.`)
const CHAPTERS = PEOPLE.map((_, i) => sentences(i).join(' '))

/** A stand-in AI: names whoever is in the passage it was sent. */
const asked: string[] = []
const complete = async ({ user }: { system: string; user: string }) => {
  asked.push(user)
  const passage = user.slice(user.indexOf('PASSAGE:'))
  const before = user.slice(0, user.indexOf('NAMES ALREADY NOTED:'))
  const here = PEOPLE.filter((p) => passage.includes(p))
  return JSON.stringify({
    part: `${here.join(' and ')} walked the wall.`,
    story: `So far: ${[...new Set([...PEOPLE.filter((p) => before.includes(p)), ...here])].join(', ')}.`,
    entries: here.map((p) => ({ name: p, kind: 'character', aliases: [], note: `${p} guards a secret.` }))
  })
}

/**
 * The alignment of the six chapters with two tracks of 360 seconds: ten seconds a sentence,
 * chapters 1 to 3 on the first track and 4 to 6 on the second.
 */
function alignment(change: (s: SyncMapSentence, chapter: number, k: number) => void = () => undefined): AlignResult {
  const list: SyncMapSentence[] = []
  PEOPLE.forEach((_, i) =>
    sentences(i).forEach((text, k) => {
      const at = ((i % 3) * 12 + k) * 10
      const s: SyncMapSentence = { id: `s${i}-${k}`, href: `OEBPS/text/c${i}.xhtml`, text, track: i < 3 ? 0 : 1, start: at, end: at + 10, kind: 'matched' }
      change(s, i, k)
      list.push(s)
    })
  )
  return {
    map: {
      version: 1,
      language: 'en',
      granularity: 'sentence',
      model: 'test',
      tracks: [
        { name: 'one', duration: 360 },
        { name: 'two', duration: 360 }
      ],
      chapters: [],
      sentences: list,
      stats: { sentences: list.length, matched: list.length, interpolated: 0, unread: 0, audioSeconds: 720, alignedSeconds: 720 }
    },
    markup: {}
  }
}

let sequelize: Awaited<ReturnType<typeof freshDatabase>>
let queue: JobQueue
let app: ReturnType<typeof createApp>
let reader: Awaited<ReturnType<typeof userWithToken>>
let guest: Awaited<ReturnType<typeof userWithToken>>
let config: AiConfig | null = null
let lib: Library
let matched = ''
let unmatched = ''
let alone = ''
let pdfId = ''
let readAlong: ReadAlong

/** A book with an EPUB (when `withText`) and a two-track audiobook; answers with the audiobook's holding id. */
async function addBoth(title: string, slug: string, withText: boolean) {
  const audio = [1, 2].map((n) => path.join(dir, 'books', `${slug}-${n}.mp3`))
  for (const p of audio) writeFileSync(p, 'not really audio')
  const epub = path.join(dir, 'books', `${slug}.epub`)
  if (withText) writeFileSync(epub, makeEpub(title, CHAPTERS, false, 'Quill Marlowe'))
  const local = (files: { path: string; trackIndex?: number; durationSec?: number }[]) => [{ kind: 'local' as const, libraryId: lib.get('id') as string, files }]
  await addWork(sequelize, {
    title,
    language: 'en',
    editions: [
      ...(withText ? [{ format: 'ebook' as const, holdings: local([{ path: epub }]) }] : []),
      { format: 'audiobook' as const, holdings: local(audio.map((p, i) => ({ path: p, trackIndex: i + 1, durationSec: 360 }))) }
    ]
  })
  const text = withText ? (await File.findOne({ where: { path: epub } }))! : null
  if (text) await indexFile(sequelize, text)
  const holdingId = (await File.findOne({ where: { path: audio[0] } }))!.get('holdingId') as string
  return { holdingId, text }
}

beforeAll(async () => {
  sequelize = await freshDatabase()
  queue = new JobQueue()
  defineGuideJobs(queue, { config: () => config, complete })
  app = createApp(sequelize, { queue, ai: () => config })
  reader = await userWithToken('reader', 'user')
  guest = await userWithToken('visitor', 'guest')
  mkdirSync(path.join(dir, 'books'), { recursive: true })
  lib = await Library.create({ name: 'Books', type: 'books', folders: [path.join(dir, 'books')] })
  config = aiConfig({ AI_URL: 'http://ai.invalid/v1', AI_MODEL: 'm', AI_PART_CHARS: '1000' })

  const both = await addBoth('The Harbor Wall', 'wall', true)
  matched = both.holdingId
  const audio = await audioFilesOf(matched)
  readAlong = await ReadAlong.create({
    workId: both.text!.get('holdingId') && ((await BookTextFile.findOne({ where: { fileId: both.text!.get('id') } }))!.get('workId') as string),
    textFileId: both.text!.get('id'),
    audioHoldingId: matched,
    audioFileIds: audio.map((f) => f.get('id')),
    status: 'ready',
    language: 'en',
    inputKey: inputKeyFor(both.text!, audio),
    progress: 1,
    data: encodePayload(alignment())
  })
  unmatched = (await addBoth('The Second Wall', 'second', true)).holdingId
  alone = (await addBoth('Only Heard', 'heard', false)).holdingId

  const pdf = path.join(dir, 'books', 'wall.pdf')
  // The third page is blank, as a page with only a picture would be.
  writeFileSync(pdf, makePdf([CHAPTERS[0], CHAPTERS[1], '', CHAPTERS[2], CHAPTERS[3], CHAPTERS[4]]))
  await addWork(sequelize, { title: 'The Paper Wall', language: 'en', editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId: lib.get('id') as string, files: [{ path: pdf }] }] }] })
  pdfId = (await File.findOne({ where: { path: pdf } }))!.get('id') as string
})

afterAll(async () => {
  await sequelize.close()
})

const heard = (id: string, place: Record<string, string | number>, auth = reader.auth) => request(app).get(`/api/v2/holdings/${id}/guide`).query(place).set(auth)
const write = (id: string, place: Record<string, string | number | boolean>, auth = reader.auth) => request(app).post(`/api/v2/holdings/${id}/guide`).send(place).set(auth)
const names = (body: { entries: { name: string }[] }) => body.entries.map((e) => e.name)

describe('an audiobook matched to its ebook by a read-along', () => {
  it('stops at the last sentence the listener has heard', async () => {
    // Five seconds into the second track: chapters 1 to 3 are done, the first sentence of chapter 4 is being read.
    expect((await heard(matched, { position: 365 })).body).toMatchObject({ configured: true, available: true, exact: true, state: 'none' })
    expect(asked).toHaveLength(0)
    const started = await write(matched, { position: 365 })
    expect(started.status).toBe(202)
    expect(started.body).toMatchObject({ exact: true, state: 'working', waiting: 3 })
    await queue.drain()
    expect(asked).toHaveLength(3)
    asked.forEach((user, i) => {
      for (let later = i + 2; later <= 6; later++) expect(user).not.toContain(`secret-${later}`)
    })
    const view = (await heard(matched, { position: 365 })).body
    expect(view).toMatchObject({ state: 'ready', exact: true })
    expect(view.recap.story).toBe('So far: Ada, Bram, Cleo.')
    expect(names(view)).toEqual(['Ada', 'Bram', 'Cleo'])
  })

  it('leaves out a chapter whose last sentence is still being read', async () => {
    // Five seconds before the end of the first track, in the last sentence of chapter 3.
    const view = (await heard(matched, { position: 355 })).body
    expect(view.state).toBe('ready')
    expect(names(view)).toEqual(['Ada', 'Bram'])
    expect((await heard(matched, { position: 0 })).body).toMatchObject({ state: 'early', recap: null })
    expect((await heard(matched, {})).body).toMatchObject({ state: 'early', recap: null })
  })

  it('does not count a sentence whose time was only guessed', async () => {
    // The end of chapter 4 by the clock, but its last sentence was never heard in the audio.
    await readAlong.update({ data: encodePayload(alignment((s, chapter, k) => chapter === 3 && k === 11 && (s.kind = 'interpolated'))) })
    expect((await write(matched, { position: 480 })).body).toMatchObject({ state: 'ready', waiting: 0 })
    await readAlong.update({ data: encodePayload(alignment()) })
    expect((await write(matched, { position: 480 })).body).toMatchObject({ state: 'working', waiting: 1 })
    await queue.drain()
    expect(names((await heard(matched, { position: 480 })).body)).toEqual(['Ada', 'Bram', 'Cleo', 'Dov'])
  })

  it('skips chapters that are not narrated without running ahead', async () => {
    // Chapter 1 is a foreword the narrator leaves out; the audio starts at chapter 2.
    await readAlong.update({ data: encodePayload(alignment((s, chapter) => chapter === 0 && (s.kind = 'unread'))) })
    expect(names((await heard(matched, { position: 245 })).body)).toEqual(['Ada', 'Bram'])
    await readAlong.update({ data: encodePayload(alignment()) })
  })

  it('is not trusted once the audio files have changed', async () => {
    const first = (await audioFilesOf(matched))[0]
    await first.update({ size: 12345 })
    expect((await heard(matched, { position: 365 })).body).toEqual({ configured: true, available: false, reason: 'estimate' })
    await first.update({ size: null })
    await readAlong.update({ inputKey: inputKeyFor((await File.findByPk(readAlong.get('textFileId') as string))!, await audioFilesOf(matched)) })
    expect((await heard(matched, { position: 365 })).body).toMatchObject({ available: true, exact: true })
  })
})

describe('an audiobook with an ebook but no read-along', () => {
  it('offers an estimate, and gives one only when asked', async () => {
    const before = asked.length
    expect((await heard(unmatched, { position: 360 })).body).toEqual({ configured: true, available: false, reason: 'estimate' })
    expect((await write(unmatched, { position: 360 })).status).toBe(409)
    expect(asked).toHaveLength(before)
    // Half way through the recording, with a tenth of the book held back: two of six chapters.
    const started = await write(unmatched, { position: 360, estimate: true })
    expect(started.body).toMatchObject({ exact: false, state: 'working', waiting: 2 })
    await queue.drain()
    const view = (await heard(unmatched, { position: 360, estimate: 1 })).body
    expect(view).toMatchObject({ exact: false, state: 'ready' })
    expect(names(view)).toEqual(['Ada', 'Bram'])
    // At the very end the whole book has been heard.
    expect((await heard(unmatched, { position: 720, estimate: 1 })).body).toMatchObject({ state: 'behind', waiting: 4 })
  })
})

describe('who may use it', () => {
  it('says when no ebook of the audiobook has been read, and when recaps are off', async () => {
    expect((await heard(alone, { position: 100, estimate: 1 })).body).toEqual({ configured: true, available: false, reason: 'noText' })
    expect((await write(alone, { position: 100, estimate: true })).status).toBe(409)
    config = null
    expect((await heard(matched, { position: 365 })).body).toEqual({ configured: false, available: false })
    expect((await write(matched, { position: 365 })).status).toBe(409)
    config = aiConfig({ AI_URL: 'http://ai.invalid/v1', AI_MODEL: 'm', AI_PART_CHARS: '1000' })
  })

  it('needs a session, a real audiobook, and more than a guest account to start', async () => {
    expect((await request(app).get(`/api/v2/holdings/${matched}/guide`)).status).toBe(401)
    expect((await heard('00000000-0000-4000-8000-000000000000', { position: 1 })).status).toBe(404)
    expect((await heard('nonsense', { position: 1 })).status).toBe(404)
    expect((await write(matched, { position: 365 }, guest.auth)).status).toBe(403)
    expect((await heard(matched, { position: 365 }, guest.auth)).body.state).toBe('ready')
  })
})

describe('a PDF', () => {
  const at = (page: number) => request(app).get(`/api/v2/files/${pdfId}/guide`).query({ page, fraction: 0.99 }).set(reader.auth)

  it('has the text it carries read for search, page by page, without text recognition', async () => {
    expect((await filesToIndex(10)).map((f) => f.get('id'))).toEqual([pdfId])
    expect(await indexFile(sequelize, (await File.findByPk(pdfId))!)).toMatchObject({ status: 'done' })
    const text = (await BookTextFile.findOne({ where: { fileId: pdfId } }))!
    const rows = await BookText.findAll({ where: { textFileId: text.get('id') }, order: [['seq', 'ASC']] })
    expect(rows.map((r) => r.get('href'))).toEqual(['page:1', 'page:2', 'page:4', 'page:5', 'page:6'])
    expect((rows[0].get('text') as string).replace(/\s+/g, ' ')).toBe(CHAPTERS[0])
    expect(await filesToIndex(10)).toHaveLength(0)
  })

  it('stops before the page that is open, whatever the fraction says', async () => {
    const before = asked.length
    // Page 4 is open: pages 1 and 2 are read (3 is blank), page 4 is not.
    const started = await request(app).post(`/api/v2/files/${pdfId}/guide`).send({ page: 4, fraction: 0.99 }).set(reader.auth)
    expect(started.body).toMatchObject({ state: 'working', waiting: 2 })
    await queue.drain()
    expect(asked.slice(before)).toHaveLength(2)
    for (const user of asked.slice(before)) expect(user).not.toMatch(/secret-[3-6]/)
    expect(names((await at(4)).body)).toEqual(['Ada', 'Bram'])
    // The blank page counts for nothing; the first page has nothing behind it.
    expect(names((await at(3)).body)).toEqual(['Ada', 'Bram'])
    expect(names((await at(2)).body)).toEqual(['Ada'])
    expect((await at(1)).body).toMatchObject({ state: 'early', recap: null })
    // Past the last page with text, everything is behind the reader.
    expect((await at(7)).body).toMatchObject({ state: 'behind', waiting: 3 })
  })
})
