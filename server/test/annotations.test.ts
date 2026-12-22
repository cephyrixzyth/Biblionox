import path from 'node:path'
import request from 'supertest'
import sqlite3 from 'sqlite3'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Sequelize } from 'sequelize'
import { createApp } from '../src/app.js'
import { parseKindleClippings, parseKoreaderJson } from '../src/importers/annotations.js'
import { addWork } from '../src/library/catalog.js'
import { annotationsChangedSince, upsertAnnotation } from '../src/library/annotations.js'
import { Edition, Holding, Library, UserLibraryGrant } from '../src/model/index.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let me: Awaited<ReturnType<typeof userWithToken>>
let other: Awaited<ReturnType<typeof userWithToken>>
let workId = ''

const CLIPPINGS = `\uFEFFThe Lantern Orchard (Mira Vale)
- Your Highlight on page 12 | Location 180-182 | Added on Monday, 3 March 2025 10:00:00

The trees kept their own light.
==========
The Lantern Orchard (Mira Vale)
- Your Note on page 12 | Location 182 | Added on Monday, 3 March 2025 10:01:00

Remember this.
==========
Unknown Pamphlet
- Your Bookmark on Location 5 | Added on Tuesday, 4 March 2025 08:00:00


==========
`

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize)
  me = await userWithToken('reader', 'user')
  other = await userWithToken('other', 'user')
  workId = (await addWork(sequelize, { title: 'The Lantern Orchard: A Novel', contributors: [{ name: 'Mira Vale', role: 'author' }] })).get('id') as string
})
afterAll(() => sequelize.close())

describe('annotation parsers', () => {
  it('reads Kindle clippings and folds a note into its highlight', () => {
    const rows = parseKindleClippings(CLIPPINGS)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ kind: 'highlight', bookTitle: 'The Lantern Orchard', bookAuthor: 'Mira Vale', text: 'The trees kept their own light.', note: 'Remember this.', locator: 'location:180-182' })
    expect(rows[1]).toMatchObject({ kind: 'bookmark', bookTitle: 'Unknown Pamphlet' })
    expect(rows[0].createdAt?.getUTCFullYear()).toBe(2025)
  })

  it('reads KOReader exports in each shape', () => {
    const book = { title: 'The Lantern Orchard', author: 'Mira Vale', entries: [{ text: 'A line', note: 'Mine', chapter: 'One', page: 4, time: 1_700_000_000 }] }
    expect(parseKoreaderJson(book)).toHaveLength(1)
    expect(parseKoreaderJson([book, book])).toHaveLength(2)
    expect(parseKoreaderJson({ documents: [book] })[0]).toMatchObject({ source: 'koreader', locator: 'page:4', chapter: 'One' })
  })
})

describe('annotations API', () => {
  let id = ''

  it('exports a versioned selection for the signed-in owner only', async () => {
    const { annotation } = await upsertAnnotation({ userId: me.id, source: 'app', kind: 'highlight', workId, text: 'Portable quote', note: 'My note', locator: 'page:12' })
    const selectedId = annotation.get('id') as string
    const url = `/api/v2/annotations/export/json?ids=${selectedId}`
    try {
      const result = await request(app).get(url).set(me.auth)
      expect(result.status).toBe(200)
      expect(result.body).toMatchObject({ version: 1, annotations: [{ id: selectedId, workId, editionId: null, text: 'Portable quote', note: 'My note', locator: 'page:12', locatorKind: 'page' }] })
      expect(result.body.annotations).toHaveLength(1)
      const denied = await request(app).get(url).set(other.auth)
      expect(denied.body).toEqual({ version: 1, annotations: [] })
    } finally {
      await annotation.destroy()
    }
  })

  it('keeps two editions distinct and omits a holding after a library grant is revoked', async () => {
    const right = await Library.create({ name: 'Granted annotations', type: 'books', folders: [] })
    const left = await Library.create({ name: 'Revoked annotations', type: 'books', folders: [] })
    const limited = await userWithToken('limited-annotations', 'user')
    await limited.user.update({ allLibraries: false })
    const grants = await Promise.all([right, left].map((library) => UserLibraryGrant.create({ userId: limited.id, libraryId: library.get('id') })))
    const editions = await Promise.all([right, left].map(() => Edition.create({ format: 'ebook', workId })))
    const selection = []
    for (const [index, library] of [right, left].entries()) {
      const holding = await Holding.create({ kind: 'local', editionId: editions[index].get('id'), libraryId: library.get('id') })
      const { annotation } = await upsertAnnotation({ userId: limited.id, source: 'app', kind: 'highlight', workId, holdingId: holding.get('id') as string, text: `Edition ${index}` })
      selection.push(annotation.get('id') as string)
    }
    const url = `/api/v2/annotations/export/json?ids=${selection.join(',')}`
    const both = await request(app).get(url).set(limited.auth).expect(200)
    expect(both.body.annotations.map((row: { editionId: string }) => row.editionId)).toEqual(expect.arrayContaining(editions.map((edition) => edition.get('id'))))
    await grants[1].destroy()
    const one = await request(app).get(url).set(limited.auth).expect(200)
    expect(one.body.annotations).toHaveLength(1)
    expect(one.body.annotations[0].editionId).toBe(editions[0].get('id'))
  })

  it('keeps where a PDF highlight, pinned note and drawing sit on the page', async () => {
    const post = (body: object) => request(app).post('/api/v2/annotations').set(me.auth).send({ workId, locator: 'page:3', ...body })
    const made: string[] = []
    try {
      const highlight = await post({ kind: 'highlight', text: 'Harbor', data: { size: [300, 400], rects: [[40.04, 322.26, 60, 18]] } })
      expect(highlight.status).toBe(201)
      expect(highlight.body.data).toEqual({ size: [300, 400], rects: [[40, 322.3, 60, 18]] })
      made.push(highlight.body.id)
      const note = await post({ kind: 'note', note: 'Check this', data: { at: [120, 200] } })
      expect(note.body.data).toEqual({ at: [120, 200] })
      made.push(note.body.id)

      const stroke = { color: '#D33A2C', width: 1.5, points: [10, 10, 20, 24.44, 31, 30] }
      const drawing = await post({ kind: 'drawing', externalKey: 'ink:holding:3', data: { strokes: [stroke] } })
      expect(drawing.body.data.strokes).toEqual([{ color: '#d33a2c', width: 1.5, tool: 'pen', points: [10, 10, 20, 24.4, 31, 30] }])
      made.push(drawing.body.id)
      // Saving the page again replaces its strokes instead of adding a second drawing.
      const again = await post({ kind: 'drawing', externalKey: 'ink:holding:3', data: { strokes: [stroke, { ...stroke, tool: 'marker' }] } })
      expect(again.body.id).toBe(drawing.body.id)
      expect(again.body.data.strokes).toHaveLength(2)
      const pressed = await post({ kind: 'drawing', externalKey: 'ink:holding:4', locator: 'page:4', data: { strokes: [{ ...stroke, pressure: [0.2, 0.555, 1] }] } })
      expect(pressed.body.data.strokes[0].pressure).toEqual([0.2, 0.56, 1])
      made.push(pressed.body.id)
      expect((await post({ kind: 'drawing', data: { strokes: [{ ...stroke, pressure: [0.2, 0.5] }] } })).status).toBeGreaterThanOrEqual(400)
      const moved = await request(app).patch(`/api/v2/annotations/${note.body.id}`).set(me.auth).send({ data: { at: [10, 20] } })
      expect(moved.body.data).toEqual({ at: [10, 20] })

      // The reader's list for one book carries the positions; the list of everything does not.
      const forBook = await request(app).get(`/api/v2/annotations?workId=${workId}`).set(me.auth)
      expect(forBook.body.annotations.find((a: { id: string }) => a.id === drawing.body.id).data.strokes).toHaveLength(2)
      const all = await request(app).get('/api/v2/annotations').set(me.auth)
      expect(all.body.annotations).toHaveLength(4)
      expect(all.body.annotations.every((a: object) => !('data' in a))).toBe(true)
      const exported = await request(app).get('/api/v2/annotations/export/json').set(me.auth)
      expect(exported.body.annotations.find((a: { id: string }) => a.id === highlight.body.id).data.rects).toHaveLength(1)
      expect((await request(app).get('/api/v2/annotations/export/markdown').set(me.auth)).text).toContain('Drawing')

      for (const data of [{ strokes: [{ ...stroke, points: [1, 2, 3] }] }, { strokes: [{ ...stroke, color: 'red' }] }, { strokes: 'x' }, 'not json']) {
        expect((await post({ kind: 'drawing', data })).status).toBeGreaterThanOrEqual(400)
      }
      expect((await post({ kind: 'highlight', data: { rects: [[1, 2, 3]] } })).status).toBeGreaterThanOrEqual(400)
    } finally {
      for (const one of made) await request(app).delete(`/api/v2/annotations/${one}`).set(me.auth)
    }
  })

  it('creates, lists, edits and deletes a reader highlight', async () => {
    const made = await request(app).post('/api/v2/annotations').set(me.auth).send({ workId, kind: 'highlight', text: 'Orchard light', locator: 'epubcfi(/6/4!/4/2)', color: 'yellow' })
    expect(made.status).toBe(201)
    id = made.body.id
    expect(made.body.source).toBe('app')
    const list = await request(app).get(`/api/v2/annotations?workId=${workId}`).set(me.auth)
    expect(list.body.annotations.map((a: { id: string }) => a.id)).toEqual([id])
    expect((await request(app).get(`/api/v2/annotations?workId=${workId}`).set(other.auth)).body.annotations).toEqual([])
    expect((await request(app).patch(`/api/v2/annotations/${id}`).set(other.auth).send({ note: 'x' })).status).toBe(404)
    expect((await request(app).patch(`/api/v2/annotations/${id}`).set(me.auth).send({ note: 'Lovely' })).body.note).toBe('Lovely')
    expect((await request(app).get('/api/v2/annotations?q=lovely').set(me.auth)).body.annotations).toHaveLength(1)
    const since = new Date(Date.now() - 1000)
    expect((await request(app).delete(`/api/v2/annotations/${id}`).set(me.auth)).status).toBe(204)
    expect((await request(app).get('/api/v2/annotations').set(me.auth)).body.annotations).toEqual([])
    const changes = await annotationsChangedSince(me.id, since)
    expect(changes.find((a) => a.get('id') === id)?.get('deletedAt')).not.toBeNull()
  })

  it('brings a deleted synced annotation back when saved again', async () => {
    const first = await upsertAnnotation({ userId: me.id, source: 'koreader', externalKey: 'k1', kind: 'highlight', text: 'Hi' })
    await first.annotation.update({ deletedAt: new Date() })
    const again = await upsertAnnotation({ userId: me.id, source: 'koreader', externalKey: 'k1', kind: 'highlight', text: 'Hi again' })
    expect(again.created).toBe(false)
    expect(again.annotation.get('deletedAt')).toBeNull()
    expect(again.annotation.get('text')).toBe('Hi again')
    await again.annotation.update({ deletedAt: new Date() })
  })

  it('imports Kindle clippings once, linking the book by title', async () => {
    const res = await request(app).post('/api/v2/annotations/import/kindle').set(me.auth).set('Content-Type', 'text/plain').send(CLIPPINGS)
    expect(res.body).toMatchObject({ read: 2, created: 2, linked: 1, unlinkedBooks: ['Unknown Pamphlet'] })
    const again = await request(app).post('/api/v2/annotations/import/kindle').set(me.auth).set('Content-Type', 'text/plain').send(CLIPPINGS)
    expect(again.body).toMatchObject({ created: 0, updated: 2 })
  })

  it('imports highlights from a Kobo database file', async () => {
    const file = path.join(tempDir('kobo'), 'KoboReader.sqlite')
    const db = new sqlite3.Database(file)
    const run = (sql: string, params: unknown[] = []) => new Promise<void>((ok, fail) => db.run(sql, params, (e) => (e ? fail(e) : ok())))
    await run('CREATE TABLE content (ContentID TEXT, ContentType INTEGER, Title TEXT, Attribution TEXT)')
    await run('CREATE TABLE Bookmark (BookmarkID TEXT, VolumeID TEXT, ContentID TEXT, StartContainerPath TEXT, Text TEXT, Annotation TEXT, DateCreated TEXT, Type TEXT)')
    await run('INSERT INTO content VALUES (?, 6, ?, ?)', ['vol1', 'The Lantern Orchard', 'Mira Vale'])
    await run('INSERT INTO content VALUES (?, 9, ?, NULL)', ['vol1#ch2', 'Chapter Two'])
    await run('INSERT INTO Bookmark VALUES (?, ?, ?, ?, ?, ?, ?, ?)', ['b1', 'vol1', 'vol1#ch2', 'span#p3', 'Kobo line', null, '2025-03-04T10:00:00.000', 'highlight'])
    await run('INSERT INTO Bookmark VALUES (?, ?, ?, ?, ?, ?, ?, ?)', ['b2', 'vol1', 'vol1#ch2', 'span#p9', null, null, '2025-03-04T11:00:00.000', 'dogear'])
    await new Promise<void>((ok) => db.close(() => ok()))
    const { readFileSync } = await import('node:fs')
    const res = await request(app).post('/api/v2/annotations/import/kobo').set(me.auth).set('Content-Type', 'application/octet-stream').send(readFileSync(file))
    expect(res.body).toMatchObject({ read: 2, created: 2, linked: 2 })
    const kobo = await request(app).get('/api/v2/annotations?source=kobo').set(me.auth)
    expect(kobo.body.annotations.map((a: { kind: string }) => a.kind).sort()).toEqual(['bookmark', 'highlight'])
    expect(kobo.body.annotations.find((a: { kind: string }) => a.kind === 'highlight').chapter).toBe('Chapter Two')
  })

  it('exports Markdown and Readwise CSV', async () => {
    const md = await request(app).get('/api/v2/annotations/export/markdown').set(me.auth)
    expect(md.text).toContain('## The Lantern Orchard: A Novel')
    expect(md.text).toContain('> The trees kept their own light.')
    expect(md.text).toContain('**Note:** Remember this.')
    const csv = await request(app).get('/api/v2/annotations/export/readwise').set(me.auth)
    const lines = csv.text.trim().split('\n')
    expect(lines[0]).toBe('Highlight,Title,Author,URL,Note,Location,Location Type,Date')
    expect(lines.some((l) => l.startsWith('The trees kept their own light.,The Lantern Orchard: A Novel,Mira Vale,,Remember this.,180,location,'))).toBe(true)
  })
})
