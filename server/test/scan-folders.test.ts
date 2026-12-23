import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { scanLibrary } from '../src/library/scan.js'
import { Contributor, Holding, Library, Series, Work, WorkSeries } from '../src/model/index.js'
import { makeEpub } from './helpers/epub.js'
import { freshDatabase } from './helpers.js'

const sequelize = await freshDatabase()
const dir = mkdtempSync(path.join(tmpdir(), 'scan-folders-'))
afterAll(() => sequelize.close())

describe('folder layouts the scan understands', () => {
  it('joins an ebook kept as Author/Title/Title.epub with its audiobook in the same layout', async () => {
    const books = path.join(dir, 'books', 'Ada Example', 'Night Signals')
    const audio = path.join(dir, 'audio', 'Ada Example', 'Night Signals')
    mkdirSync(books, { recursive: true })
    mkdirSync(audio, { recursive: true })
    writeFileSync(path.join(books, 'Night Signals.epub'), makeEpub('Night Signals'))
    writeFileSync(path.join(audio, '01.mp3'), Buffer.alloc(64, 1))
    writeFileSync(path.join(audio, '02.mp3'), Buffer.alloc(64, 2))
    const a = await Library.create({ name: 'Books', type: 'books', folders: [path.join(dir, 'books')] })
    const b = await Library.create({ name: 'Audiobooks', type: 'audiobooks', folders: [path.join(dir, 'audio')] })
    await scanLibrary(sequelize, a.get('id') as string)
    await scanLibrary(sequelize, b.get('id') as string)
    const works = await Work.findAll({ where: { title: 'Night Signals' } })
    expect(works).toHaveLength(1)
    expect(await Holding.count()).toBe(2)
    expect((await Contributor.findAll()).map((c) => c.get('name'))).toEqual(['Ada Example'])
  })

  it('reads the series and issue number of comics kept as Publisher/Series (Year)/issues', async () => {
    const folder = path.join(dir, 'comics', 'Test Publisher', 'Paper Moon (2026)')
    mkdirSync(folder, { recursive: true })
    writeFileSync(path.join(folder, 'Paper Moon 001.cbz'), Buffer.alloc(64, 1))
    writeFileSync(path.join(folder, 'Paper Moon 012.cbz'), Buffer.alloc(64, 2))
    const c = await Library.create({ name: 'Comics', type: 'comics', folders: [path.join(dir, 'comics')] })
    await scanLibrary(sequelize, c.get('id') as string)
    const series = await Series.findAll()
    expect(series.map((s) => s.get('name'))).toEqual(['Paper Moon'])
    const links = await WorkSeries.findAll({ where: { seriesId: series[0].get('id') as string } })
    expect(links.map((l) => String(l.get('position'))).sort()).toEqual(['1', '12'])
    // The series folder is not a writer.
    expect(await Contributor.count({ where: { name: 'Paper Moon (2026)' } })).toBe(0)
  })
})
