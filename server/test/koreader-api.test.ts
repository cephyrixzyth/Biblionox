import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { hashPassword, resetSigningKeyCache } from '../src/auth/index.js'
import { createSequelize } from '../src/db/index.js'
import { migrator } from '../src/db/migrate.js'
import { addWork } from '../src/library/catalog.js'
import { latestProgress, recordProgress } from '../src/library/progress.js'
import { Annotation, File, Holding, initModels, Library, User } from '../src/model/index.js'
import { createDevice, md5 } from '../src/sync/devices.js'
import { hashAllFiles, partialMd5 } from '../src/sync/document-hash.js'
import { makeEpub } from './helpers/epub.js'

const sequelize = createSequelize()
initModels(sequelize)
const app = createApp(sequelize)
const dir = mkdtempSync(path.join(tmpdir(), 'koapi-'))
let auth: Record<string, string> = {}
let userId = ''
let document = ''
let holdingId = ''
let audioHolding = ''

beforeAll(async () => {
  const umzug = migrator(sequelize)
  await umzug.down({ to: 0 })
  await umzug.up()
  resetSigningKeyCache()
  const user = await User.create({ username: 'reader', passwordHash: await hashPassword('reader password'), role: 'user' })
  userId = user.get('id') as string
  const { password } = await createDevice(userId, 'kosync', 'KOReader')
  auth = { 'x-auth-user': 'reader', 'x-auth-key': md5(password!) }
  const lib = await Library.create({ name: 'Books', type: 'books', folders: [dir] })
  const p = path.join(dir, 'Quiet Harbor.epub')
  writeFileSync(p, makeEpub('Quiet Harbor'))
  await addWork(sequelize, {
    title: 'Quiet Harbor',
    contributors: [{ name: 'Ada Example', role: 'author' }],
    editions: [
      { format: 'ebook', holdings: [{ kind: 'local', libraryId: lib.get('id') as string, files: [{ path: p }] }] },
      { format: 'audiobook', holdings: [{ kind: 'local', libraryId: lib.get('id') as string, files: [{ path: path.join(dir, 'a.mp3') }] }] }
    ]
  })
  holdingId = (await File.findOne({ where: { path: p } }))!.get('holdingId') as string
  audioHolding = (await Holding.findOne({ where: { id: (await File.findOne({ where: { path: path.join(dir, 'a.mp3') } }))!.get('holdingId') } }))!.get('id') as string
  await hashAllFiles()
  document = await partialMd5(p)
})
afterAll(() => sequelize.close())

describe('KOReader plugin API', () => {
  it('needs the sync credentials', async () => {
    expect((await request(app).get(`/api/v2/koreader/books/${document}`)).status).toBe(401)
  })

  it('finds the book and the newest position from any copy of the work', async () => {
    await recordProgress({ userId, holdingId: audioHolding, fraction: 0.4, device: 'Phone' })
    const res = await request(app).get(`/api/v2/koreader/books/${document}`).set(auth)
    expect(res.body.book).toMatchObject({ holdingId, title: 'Quiet Harbor', authors: ['Ada Example'] })
    expect(res.body.progress).toMatchObject({ fraction: 0.4, device: 'Phone', otherCopy: true })
    const byTitle = await request(app).get(`/api/v2/koreader/books/${md5('elsewhere')}?title=quiet%20harbor&author=Ada%20Example`).set(auth)
    expect(byTitle.body.book.workId).toBe(res.body.book.workId)
    expect((await request(app).get(`/api/v2/koreader/books/${md5('nothing')}`).set(auth)).body).toEqual({ book: null, progress: null })
  })

  it('marks a book read', async () => {
    await request(app).put(`/api/v2/koreader/books/${document}/status`).set(auth).send({ status: 'finished' }).expect(200)
    const latest = await latestProgress(userId, holdingId)
    expect(latest?.get('finished')).toBe(true)
    expect(latest?.get('fraction')).toBe(1)
  })

  it('keeps highlights in step with KOReader, removals included', async () => {
    const a = { datetime: '2026-12-01 10:00:00', text: 'The harbor slept!', chapter: 'Chapter 1', pos0: '/body/DocFragment/body/p/text().22', pos1: '/body/DocFragment/body/p/text().39', color: 'yellow', drawer: 'lighten' }
    const b = { datetime: '2026-12-01 10:05:00', text: 'Did anyone notice?', note: 'Ask later', pos0: '/x.1', pos1: '/x.9' }
    const first = await request(app).put(`/api/v2/koreader/books/${document}/annotations`).set(auth).send({ title: 'Quiet Harbor', annotations: [a, b] })
    expect(first.body).toEqual({ saved: 2, deleted: 0, matched: true })
    const rows = await Annotation.findAll({ where: { userId, source: 'koreader' }, order: [['createdAt', 'ASC']] })
    expect(rows.map((r) => [r.get('kind'), r.get('text'), r.get('holdingId')])).toEqual([
      ['highlight', 'The harbor slept!', holdingId],
      ['note', 'Did anyone notice?', holdingId]
    ])
    // The first is a range the web and phone readers draw; the other points at nothing in this book.
    expect(rows[0].get('locator')).toBe('epubcfi(/6/2!/4/4,/1:22,/1:39)')
    expect(JSON.parse(rows[1].get('locator') as string)).toMatchObject({ type: 'koreader', pos0: '/x.1' })
    const second = await request(app).put(`/api/v2/koreader/books/${document}/annotations`).set(auth).send({ annotations: [{ ...a, note: 'Lovely' }] })
    expect(second.body).toMatchObject({ saved: 1, deleted: 1 })
    const list = await request(app).get(`/api/v2/koreader/books/${document}/annotations`).set(auth)
    expect(list.body.annotations.map((x: { text: string; note: string }) => [x.text, x.note])).toEqual([['The harbor slept!', 'Lovely']])
  })
})
