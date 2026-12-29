import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { File, Library } from '../src/model/index.js'
import type { DictionaryEntry, DictionaryShelf } from '../src/reading/dictionary.js'
import { countWords, forgetCounts, hardWords, shortHint } from '../src/reading/hard-words.js'
import { indexFile } from '../src/search/indexer.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

const entry = (word: string, definition: string, kind: 'text' | 'html' = 'text'): DictionaryEntry => ({ dictionary: 'D', word, kind, definition })
const MEANINGS: Record<string, string> = { walk: 'To go on foot.', gunwale: 'The upper edge of the side of a boat.', lantern: 'A lamp in a case.' }
const lookup = (word: string) => {
  const form = [word, word.replace(/s$/, ''), word.replace(/ed$/, '')].find((w) => MEANINGS[w])
  return form ? [entry(form, MEANINGS[form])] : []
}

describe('hints', () => {
  it('shortens an entry to its first meaning', () => {
    expect(shortHint(entry('gunwale', '[ˈɡʌn(ə)l]\nnoun\n1. The upper edge of a boat’s side.\n2. Else.'))).toBe('The upper edge of a boat’s side.')
    expect(shortHint(entry('brig', '<b>brig</b><br><i>noun</i><ol><li>A ship with two masts &amp; square sails.</li><li>A jail.</li></ol>', 'html'))).toBe('A ship with two masts & square sails.')
    const long = shortHint(entry('x', `${'word '.repeat(40)}`))
    expect(long.length).toBeLessThanOrEqual(91)
    expect(long.endsWith('…')).toBe(true)
  })

  it('finds words that are seldom used, whatever their ending, and no book’s pet word', () => {
    const plain = 'they walk by the lantern and '.repeat(400)
    const counts = countWords([[plain], [plain], [`${plain} ${'gunwale '.repeat(500)}`]])
    // Three books at most three times each: "lantern" and "walk" count 9, "gunwale" 3.
    expect(counts.of.get('gunwale')).toBe(3)
    const million = { ...counts, total: 1_000_000 }
    expect(hardWords(['walked', 'gunwales', 'lantern', 'zzz'], million, 1, 'en', lookup)).toEqual({ gunwales: 'The upper edge of the side of a boat.' })
    expect(Object.keys(hardWords(['walked', 'gunwales', 'lantern'], million, 2, 'en', lookup))).toEqual(['walked', 'gunwales', 'lantern'])
  })
})

describe('over the library', () => {
  const dir = tempDir('hard')
  let sequelize: Awaited<ReturnType<typeof freshDatabase>>
  let app: ReturnType<typeof createApp>
  let reader: Awaited<ReturnType<typeof userWithToken>>
  let lib: Library
  const add = async (n: number, language: string) => {
    const file = path.join(dir, 'books', `${language}${n}.txt`)
    writeFileSync(file, Array.from({ length: 60 }, () => 'they walk along the quay with a lantern in the evening rain '.repeat(15)).join('\n\n'))
    await addWork(sequelize, { title: `Book ${language}${n}`, language, editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId: lib.get('id') as string, files: [{ path: file }] }] }] })
    await indexFile(sequelize, (await File.findOne({ where: { path: file } }))!)
  }
  beforeAll(async () => {
    sequelize = await freshDatabase()
    mkdirSync(path.join(dir, 'books'), { recursive: true })
    app = createApp(sequelize, { dictionaries: { lookup, list: () => [] } as unknown as DictionaryShelf })
    reader = await userWithToken('reader', 'user')
    lib = await Library.create({ name: 'Books', type: 'books', folders: [path.join(dir, 'books')] })
    await add(1, 'en')
    await add(2, 'en-GB')
  })
  beforeEach(forgetCounts)
  afterAll(() => sequelize.close())
  const ask = (body: object) => request(app).post('/api/v2/reading/hard-words').send(body).set(reader.auth)

  it('waits until there are enough books in the language to go by', async () => {
    expect((await ask({ words: ['gunwale'], language: 'en' })).body).toEqual({ ready: false, words: {} })
    await add(3, 'es')
    expect((await ask({ words: ['gunwale'], language: 'en' })).body.ready).toBe(false)
    await add(4, 'en')
    // The last answer was not kept, so the new book counts at once.
    expect((await ask({ words: ['gunwale', 'walked', 7, 'nosuch'], language: 'en-US', level: 1 })).body).toEqual({ ready: true, words: { gunwale: 'The upper edge of the side of a boat.' } })
    expect((await request(app).post('/api/v2/reading/hard-words').send({ words: [] })).status).toBe(401)
  })
})
