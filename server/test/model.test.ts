import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createSequelize } from '../src/db/index.js'
import { migrator } from '../src/db/migrate.js'
import { addWork, sortKey } from '../src/library/catalog.js'
import { lend, overdueLoans, returnLoan } from '../src/library/loans.js'
import { clearOverride, effective, recordProvider, setOverride } from '../src/library/metadata.js'
import { markMissing, markPresent } from '../src/library/missing.js'
import { latestProgress, latestProgressForWork, recordProgress } from '../src/library/progress.js'
import { Edition, File, Holding, initModels, Library, User, Work } from '../src/model/index.js'

// Runs against DB_DIALECT, so the CI matrix covers all five databases.
const sequelize = createSequelize()
initModels(sequelize)
const umzug = migrator(sequelize)

beforeAll(async () => {
  await umzug.down({ to: 0 })
  await umzug.up()
})
afterAll(() => sequelize.close())

async function fixtureWork(folder = 'Brass') {
  const library = await Library.create({ name: 'Books', type: 'books', folders: ['/media/books'] })
  const libraryId = library.get('id') as string
  const work = await addWork(sequelize, {
    title: 'The Brass Horizon',
    contributors: [{ name: 'Ada Example', role: 'author' }],
    series: [{ name: 'Horizon Cycle', position: '1' }],
    editions: [
      {
        format: 'audiobook',
        durationSec: 160,
        contributors: [{ name: 'Sam Reader', role: 'narrator' }],
        holdings: [
          {
            kind: 'local',
            libraryId,
            files: [
              { path: `/media/books/${folder}/01.mp3`, trackIndex: 1, durationSec: 80 },
              { path: `/media/books/${folder}/02.mp3`, trackIndex: 2, durationSec: 80 }
            ]
          }
        ]
      },
      { format: 'ebook', holdings: [{ kind: 'local', libraryId, files: [{ path: `/media/books/${folder}/brass.epub` }] }] },
      { format: 'physical', isbn: '9780000000002', holdings: [{ kind: 'physical', room: 'Living room', shelf: 'B2' }] }
    ]
  })
  return { work, libraryId }
}

describe('library model', () => {
  it('migrates down and up again cleanly', async () => {
    await umzug.down({ to: 0 })
    expect((await umzug.pending()).length).toBeGreaterThan(0)
    await umzug.up()
    expect(await umzug.pending()).toHaveLength(0)
  })

  it('stores one work with audiobook, ebook and physical holdings', async () => {
    const { work } = await fixtureWork()
    const loaded = await Work.findByPk(work.get('id') as string, {
      include: [{ model: Edition, as: 'editions', include: [{ model: Holding, as: 'holdings', include: [{ model: File, as: 'files' }] }] }]
    })
    const editions = loaded!.get('editions') as Edition[]
    expect(editions.map((e) => e.get('format')).sort()).toEqual(['audiobook', 'ebook', 'physical'])
    const audio = editions.find((e) => e.get('format') === 'audiobook')!
    const files = (audio.get('holdings') as Holding[])[0].get('files') as File[]
    expect(files).toHaveLength(2)
    expect(loaded!.get('sortTitle')).toBe('Brass Horizon')
    expect(loaded!.get('externalIds')).toEqual({})
  })

  it('rejects a second file with the same path', async () => {
    const holding = await Holding.findOne({ where: { kind: 'local' } })
    await expect(File.create({ holdingId: holding!.get('id'), path: '/media/books/Brass/01.mp3', pathHash: (await File.findOne())!.get('pathHash') })).rejects.toThrow()
  })

  it('keeps user edits when a provider refreshes', async () => {
    const work = (await Work.findOne())!
    const id = work.get('id') as string
    await recordProvider('work', id, 'openlibrary', 'description', 'From the provider')
    await setOverride('work', id, 'description', 'My own words')
    await recordProvider('work', id, 'openlibrary', 'description', 'Refreshed by the provider')
    expect(await effective('work', id, 'description', ['openlibrary'])).toEqual({ value: 'My own words', source: 'user' })
    await clearOverride('work', id, 'description')
    expect((await effective('work', id, 'description', ['openlibrary'])).value).toBe('Refreshed by the provider')
    expect((await effective('work', id, 'publisher', ['openlibrary'], 'From file')).value).toBe('From file')
  })

  it('resumes across formats from the progress log', async () => {
    const user = await User.create({ username: 'listener' })
    const userId = user.get('id') as string
    const work = (await Work.findOne())!
    const holdings = await Holding.findAll({ where: { kind: 'local' }, include: [{ model: Edition, as: 'edition' }] })
    const audio = holdings.find((h) => (h.get('edition') as Edition).get('format') === 'audiobook')!
    const ebook = holdings.find((h) => (h.get('edition') as Edition).get('format') === 'ebook')!
    await recordProgress({ userId, holdingId: audio.get('id') as string, fraction: 0.25, positionSec: 40, device: 'phone', at: new Date(Date.UTC(2026, 0, 1)) })
    await recordProgress({ userId, holdingId: ebook.get('id') as string, fraction: 0.5, locator: 'epubcfi(/6/4)', device: 'tablet', at: new Date(Date.UTC(2026, 0, 2)) })
    await recordProgress({ userId, holdingId: audio.get('id') as string, fraction: 1.5, at: new Date(Date.UTC(2025, 0, 1)) })

    const latestAudio = await latestProgress(userId, audio.get('id') as string)
    expect(latestAudio!.get('positionSec')).toBe(40)
    const latest = await latestProgressForWork(userId, work.get('id') as string)
    expect(latest!.get('device')).toBe('tablet')
    expect(latest!.get('fraction')).toBe(0.5)
  })

  it('lends physical copies only, one loan at a time, and lists overdue ones', async () => {
    const physical = (await Holding.findOne({ where: { kind: 'physical' } }))!
    const local = (await Holding.findOne({ where: { kind: 'local' } }))!
    await expect(lend(local.get('id') as string, 'Friend')).rejects.toThrow(/physical/)
    const loan = await lend(physical.get('id') as string, 'Friend', new Date(Date.UTC(2026, 0, 10)))
    await expect(lend(physical.get('id') as string, 'Someone else')).rejects.toThrow(/already/)
    expect(await overdueLoans(new Date(Date.UTC(2026, 0, 11)))).toHaveLength(1)
    await returnLoan(loan.get('id') as string)
    expect(await overdueLoans(new Date(Date.UTC(2026, 0, 11)))).toHaveLength(0)
  })

  it('deletes a missing work only after two checks 12 hours apart, with everything under it', async () => {
    const { work } = await fixtureWork('Brass copy')
    const id = work.get('id') as string
    const t0 = new Date(Date.UTC(2026, 0, 1, 0))
    expect(await markMissing(id, t0)).toBe(false)
    expect(await markMissing(id, new Date(Date.UTC(2026, 0, 1, 6)))).toBe(false)
    await markPresent(id)
    expect(await markMissing(id, new Date(Date.UTC(2026, 0, 2, 0)))).toBe(false)
    const editions = await Edition.count({ where: { workId: id } })
    expect(editions).toBe(3)
    expect(await markMissing(id, new Date(Date.UTC(2026, 0, 2, 13)))).toBe(true)
    expect(await Work.findByPk(id)).toBeNull()
    expect(await Edition.count({ where: { workId: id } })).toBe(0)
  })

  it('validates enumerated fields', async () => {
    await expect(Library.create({ name: 'Bad', type: 'vinyl' })).rejects.toThrow()
  })
})

describe('sortKey', () => {
  it('ignores leading articles', () => {
    expect(sortKey('The Brass Horizon')).toBe('Brass Horizon')
    expect(sortKey('An Orbit')).toBe('Orbit')
    expect(sortKey('Anthem')).toBe('Anthem')
  })
})
