import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { BookText, BookTextFile, File, Library, Work } from '../src/model/index.js'
import { measure, readingEase } from '../src/search/facts.js'
import { freshDatabase, userWithToken } from './helpers.js'

describe('measuring text', () => {
  it('counts words and sentences', () => {
    expect(measure("The cat sat. Didn't it? Yes, well-fed!", 'en')).toMatchObject({ words: 7, sentences: 3 })
  })
  it('counts words where they are written without spaces', () => {
    expect(measure('私は本を読みます。', 'ja').words).toBeGreaterThan(3)
  })
  it('finds plain text easier than dense text', () => {
    const plain = readingEase(measure('The cat sat on the mat. It was a big red cat. The dog ran to it.', 'en'), 'en')!
    const dense = readingEase(measure('Institutional considerations necessitate comprehensive organisational transformation, notwithstanding considerable administrative complications.', 'en'), 'en')!
    expect(plain).toBeGreaterThan(80)
    expect(dense).toBeLessThan(20)
  })
  it('gives no ease for a language it has no measure for, or no text', () => {
    expect(readingEase(measure('Der Hund schläft.', 'de'), 'de')).toBeNull()
    expect(readingEase(measure('', 'en'), 'en')).toBeNull()
    expect(readingEase(measure('Some words.', null), null)).toBeNull()
  })
})

describe('the length of a book', () => {
  let sequelize: Sequelize
  let app: ReturnType<typeof createApp>
  let auth: Record<string, string>
  let workId = ''
  let bare = ''
  beforeAll(async () => {
    sequelize = await freshDatabase()
    app = createApp(sequelize)
    auth = (await userWithToken('ada', 'user')).auth
    const lib = await Library.create({ name: 'Books', type: 'books', folders: ['/b'] })
    const make = async (title: string) =>
      ((await addWork(sequelize, { title, language: 'en-GB', editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId: lib.get('id') as string, files: [{ path: `/b/${title}.epub` }] }] }] })) as Work).get('id') as string
    workId = await make('Orbit')
    bare = await make('Bare')
    const file = await File.findOne({ where: { path: '/b/Orbit.epub' } })
    const row = await BookTextFile.create({ fileId: file!.get('id'), workId, status: 'done', passages: 2, indexedAt: new Date() })
    await BookText.bulkCreate(['The cat sat on the mat.', 'It ran to the red dog.'].map((text, seq) => ({ textFileId: row.get('id'), workId, seq, text, norm: text.toLowerCase() })))
  })
  afterAll(() => sequelize.close())

  it('adds up the words of the whole book', async () => {
    const r = await request(app).get(`/api/v2/works/${workId}/text-facts`).set(auth)
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ words: 12, partial: false })
    expect(r.body.ease).toBeGreaterThan(80)
  })
  it('says nothing for a book whose text has not been read', async () => {
    expect((await request(app).get(`/api/v2/works/${bare}/text-facts`).set(auth)).body).toEqual({ words: null, ease: null, partial: false })
  })
  it('hides a book the person may not see', async () => {
    expect((await request(app).get('/api/v2/works/0b9e4f9c-1111-4222-8333-944455556666/text-facts').set(auth)).status).toBe(404)
  })
})
