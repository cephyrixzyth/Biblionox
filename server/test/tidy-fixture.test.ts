import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Sequelize } from 'sequelize'
import { applyMoves, planRename, undoLatest } from '../src/housekeeping/rename.js'
import { pathHash } from '../src/library/paths.js'
import { Contributor, Edition, File, Holding, Library, Series, Work, WorkContributor, WorkSeries } from '../src/model/index.js'
import { freshDatabase, tempDir } from './helpers.js'

// The milestone target is a 10,000-book library. SQLite runs the full size; the server databases
// run a smaller one by default to keep CI time sensible. TIDY_FIXTURE_BOOKS overrides both.
const BOOKS = Number(process.env.TIDY_FIXTURE_BOOKS ?? ((process.env.DB_DIALECT ?? 'sqlite') === 'sqlite' ? 10_000 : 1_000))

let sequelize: Sequelize
let root = ''
let libraryId = ''

beforeAll(async () => {
  sequelize = await freshDatabase()
  root = tempDir('tidy')
  libraryId = (await Library.create({ name: 'Fixture', type: 'books', folders: [root] })).get('id') as string
  const authors = Array.from({ length: 200 }, (_, i) => ({ id: randomUUID(), name: `Author ${String(i).padStart(3, '0')}` }))
  const series = Array.from({ length: 500 }, (_, i) => ({ id: randomUUID(), name: `Saga ${i}` }))
  await Contributor.bulkCreate(authors)
  await Series.bulkCreate(series)
  const chunk = 500
  for (let start = 0; start < BOOKS; start += chunk) {
    const works = [], credits = [], links = [], editions = [], holdings = [], files = []
    for (let i = start; i < Math.min(start + chunk, BOOKS); i++) {
      const workId = randomUUID()
      const editionId = randomUUID()
      const holdingId = randomUUID()
      // Messy starting layout: everything flat, named by number.
      const folder = path.join(root, 'unsorted', `book-${i}`)
      const file = path.join(folder, `book-${i}.epub`)
      mkdirSync(folder, { recursive: true })
      writeFileSync(file, String(i))
      works.push({ id: workId, title: `Title ${i}`, sortTitle: `Title ${i}` })
      credits.push({ id: randomUUID(), workId, contributorId: authors[i % authors.length].id, role: 'author', position: 0 })
      if (i % 3 === 0) links.push({ id: randomUUID(), workId, seriesId: series[i % series.length].id, position: String((i % 7) + 1) })
      editions.push({ id: editionId, workId, format: 'ebook' })
      holdings.push({ id: holdingId, editionId, libraryId, kind: 'local', folder })
      files.push({ id: randomUUID(), holdingId, path: file, pathHash: pathHash(file), size: 1, mime: 'application/epub+zip' })
    }
    await Work.bulkCreate(works)
    await WorkContributor.bulkCreate(credits)
    await WorkSeries.bulkCreate(links)
    await Edition.bulkCreate(editions)
    await Holding.bulkCreate(holdings)
    await File.bulkCreate(files)
  }
}, 600_000)
afterAll(() => sequelize.close())

describe(`tidying a ${BOOKS}-book library`, () => {
  it('previews, applies and undoes a rename of every book', async () => {
    const plan = await planRename({ libraryId, template: '{author}/[{series}/][{position} - ]{title}' })
    expect(plan.moves).toHaveLength(BOOKS)
    expect(plan.conflicts).toBe(0)
    expect(plan.moves.every((m) => m.mode === 'folder')).toBe(true)
    const sample = plan.moves.find((m) => m.title === 'Title 3')!
    expect(sample.toFolder).toBe(path.join(root, 'Author 003', 'Saga 3', '4 - Title 3'))
    // Nothing moved during the preview.
    expect(existsSync(path.join(root, 'unsorted', 'book-3', 'book-3.epub'))).toBe(true)

    await applyMoves(sequelize, plan.moves)
    expect(existsSync(path.join(root, 'Author 003', 'Saga 3', '4 - Title 3', 'book-3.epub'))).toBe(true)
    expect(existsSync(path.join(root, 'unsorted'))).toBe(false)
    const moved = await File.findOne({ where: { pathHash: pathHash(path.join(root, 'Author 003', 'Saga 3', '4 - Title 3', 'book-3.epub')) } })
    expect(moved).not.toBeNull()
    expect((await planRename({ libraryId, template: '{author}/[{series}/][{position} - ]{title}' })).unchanged).toBe(BOOKS)

    await undoLatest(sequelize)
    expect(existsSync(path.join(root, 'unsorted', 'book-3', 'book-3.epub'))).toBe(true)
    expect(existsSync(path.join(root, 'Author 003'))).toBe(false)
    expect(await File.count({ where: { pathHash: pathHash(path.join(root, 'unsorted', `book-${BOOKS - 1}`, `book-${BOOKS - 1}.epub`)) } })).toBe(1)
  }, 600_000)
})
