import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { applyHealthFix, healthReport } from '../src/housekeeping/health.js'
import { JobQueue } from '../src/jobs/queue.js'
import { defineLibraryJobs, lastScans, LIBRARY_SCAN_ALL_JOB, LIBRARY_SCAN_JOB, scanEveryMinutes, scanLibrary, scheduleLibraryScans } from '../src/library/scan.js'
import { File, Holding, Job, Library, Work } from '../src/model/index.js'
import { makeEpub } from './helpers/epub.js'
import { freshDatabase } from './helpers.js'

const sequelize = await freshDatabase()
const dir = mkdtempSync(path.join(tmpdir(), 'scan-'))
const audio = path.join(dir, 'Ada Example', 'Night Signals')
mkdirSync(audio, { recursive: true })
writeFileSync(path.join(audio, '02.mp3'), Buffer.alloc(64, 2))
writeFileSync(path.join(audio, '03.mp3'), Buffer.alloc(64, 3))
const epub = path.join(dir, 'Harbor Lights.epub')
writeFileSync(epub, makeEpub('Harbor Lights'))
const library = await Library.create({ name: 'Books', type: 'books', folders: [dir] })
const libraryId = library.get('id') as string

afterAll(() => sequelize.close())

describe('library scans', () => {
  it('adds a track that arrives later to the audiobook it belongs to, even when it sorts first', async () => {
    expect(await scanLibrary(sequelize, libraryId)).toMatchObject({ added: 2, known: 0, filesAdded: 0, missing: 0 })
    writeFileSync(path.join(audio, '01.mp3'), Buffer.alloc(64, 1))
    expect(await scanLibrary(sequelize, libraryId)).toMatchObject({ added: 0, known: 2, filesAdded: 1, missing: 0 })
    expect(await Work.count()).toBe(2)
    const tracks = await File.findAll({ where: { path: [1, 2, 3].map((n) => path.join(audio, `0${n}.mp3`)) } })
    expect(tracks).toHaveLength(3)
    expect(new Set(tracks.map((t) => t.get('holdingId'))).size).toBe(1)
    expect(await scanLibrary(sequelize, libraryId)).toMatchObject({ added: 0, known: 2, filesAdded: 0 })
  })

  it('reports a file that is gone, keeps the book, and removes it only when asked', async () => {
    rmSync(epub)
    expect(await scanLibrary(sequelize, libraryId)).toMatchObject({ added: 0, missing: 1 })
    expect(await File.count({ where: { path: epub } })).toBe(1)
    const issues = await healthReport(['missing-file'])
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({ kind: 'missing-file', title: 'Harbor Lights', fixes: ['remove-missing', 'ignore'] })
    const holdings = await Holding.count()
    await applyHealthFix(issues[0], 'remove-missing')
    expect(await File.count({ where: { path: epub } })).toBe(0)
    // The copy that held only that file goes with it.
    expect(await Holding.count()).toBe(holdings - 1)
  })

  it('counts nothing as missing while the library folder itself is not there', async () => {
    const away = await Library.create({ name: 'Away', type: 'books', folders: [path.join(dir, 'not-mounted')] })
    const report = await scanLibrary(sequelize, away.get('id') as string)
    expect(report.missing).toBe(0)
    expect(report.problems[0]).toContain('does not exist')
  })

  it('looks over every library on a schedule, without doubling a scan already waiting', async () => {
    expect(scanEveryMinutes({})).toBe(60)
    expect(scanEveryMinutes({ LIBRARY_SCAN_MINUTES: '0' })).toBe(0)
    expect(scanEveryMinutes({ LIBRARY_SCAN_MINUTES: 'off' })).toBe(0)
    expect(scanEveryMinutes({ LIBRARY_SCAN_MINUTES: '1' })).toBe(5)
    const queue = new JobQueue()
    defineLibraryJobs(queue, sequelize)
    queue.define('audio.probe', { stages: [] })
    await Job.destroy({ where: {} })
    await scheduleLibraryScans(queue)
    await scheduleLibraryScans(queue)
    expect(await Job.count({ where: { type: LIBRARY_SCAN_ALL_JOB } })).toBe(1)
    await Job.update({ runAfter: new Date() }, { where: { type: LIBRARY_SCAN_ALL_JOB } })
    await queue.enqueue(LIBRARY_SCAN_JOB, { libraryId }, { runAfter: new Date(Date.now() + 3_600_000) })
    await queue.drain()
    // The "Away" library gets a scan; "Books" already had one waiting. The next round is queued.
    expect(await Job.count({ where: { type: LIBRARY_SCAN_JOB } })).toBe(2)
    expect(await Job.count({ where: { type: LIBRARY_SCAN_ALL_JOB, status: 'queued' } })).toBe(1)
  })

  it('joins an ebook and its audiobook when both libraries are scanned at the same moment', async () => {
    const ebooks = path.join(dir, 'pair-books', 'Cy Author', 'Paper Tides')
    const audiobooks = path.join(dir, 'pair-audio', 'Cy Author', 'Paper Tides')
    mkdirSync(ebooks, { recursive: true })
    mkdirSync(audiobooks, { recursive: true })
    writeFileSync(path.join(ebooks, 'Paper Tides.epub'), makeEpub('Paper Tides', undefined, true, 'Cy Author'))
    writeFileSync(path.join(audiobooks, '01.mp3'), Buffer.alloc(64, 9))
    const queue = new JobQueue()
    defineLibraryJobs(queue, sequelize)
    queue.define('audio.probe', { stages: [] })
    await Job.destroy({ where: {} })
    for (const [name, type, folder] of [['Pair books', 'books', 'pair-books'], ['Pair audio', 'audiobooks', 'pair-audio']] as const) {
      const lib = await Library.create({ name, type, folders: [path.join(dir, folder)] })
      await queue.enqueue(LIBRARY_SCAN_JOB, { libraryId: lib.get('id') as string })
    }
    await queue.drain()
    expect(await Work.count({ where: { title: 'Paper Tides' } })).toBe(1)
  })

  it('remembers what the last scan of a library left out, and why', async () => {
    const folder = path.join(dir, 'gone-away')
    const lib = await Library.create({ name: 'Gone', type: 'books', folders: [folder] })
    const id = lib.get('id') as string
    const queue = new JobQueue()
    defineLibraryJobs(queue, sequelize)
    expect((await lastScans()).has(id)).toBe(false)
    await queue.enqueue(LIBRARY_SCAN_JOB, { libraryId: id })
    await queue.drain()
    const scan = (await lastScans()).get(id)!
    expect(scan).toMatchObject({ added: 0, missing: 0, moreProblems: 0 })
    expect(scan.problems[0]).toContain('does not exist')
    expect(scan.finishedAt).toBeTruthy()
  })
})
