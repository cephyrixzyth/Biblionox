import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createSequelize } from '../src/db/index.js'
import { migrator } from '../src/db/migrate.js'
import { importListeningRoom } from '../src/importers/listening-room.js'
import { upgradeFromListeningRoom } from '../src/importers/upgrade.js'
import { latestProgress } from '../src/library/progress.js'
import { Edition, File, Holding, initModels, Library, Podcast, PodcastEpisode, PodcastProgress, PodcastSubscription, Setting, User, Work, WorkContributor, Contributor } from '../src/model/index.js'

// A small, generated Listening Room database with the columns the importer reads.
async function makeSource(file: string) {
  const db = new Sequelize({ dialect: 'sqlite', storage: file, logging: false })
  const ts = "'2026-01-01 00:00:00'"
  const run = (sql: string) => db.query(sql)
  await run('CREATE TABLE libraries (id TEXT, name TEXT, mediaType TEXT)')
  await run('CREATE TABLE libraryFolders (id TEXT, path TEXT, libraryId TEXT)')
  await run('CREATE TABLE users (id TEXT, username TEXT, pash TEXT, type TEXT)')
  await run('CREATE TABLE libraryItems (id TEXT, libraryId TEXT, mediaId TEXT, mediaType TEXT, path TEXT, createdAt TEXT)')
  await run(
    'CREATE TABLE books (id TEXT, title TEXT, subtitle TEXT, publishedYear TEXT, publishedDate TEXT, publisher TEXT, description TEXT, isbn TEXT, asin TEXT, language TEXT, abridged INTEGER, duration REAL, narrators TEXT, audioFiles TEXT, ebookFile TEXT)'
  )
  await run('CREATE TABLE authors (id TEXT, name TEXT)')
  await run('CREATE TABLE bookAuthors (id TEXT, bookId TEXT, authorId TEXT, createdAt TEXT)')
  await run('CREATE TABLE series (id TEXT, name TEXT)')
  await run('CREATE TABLE bookSeries (id TEXT, bookId TEXT, seriesId TEXT, sequence TEXT)')
  await run(
    'CREATE TABLE mediaProgresses (id TEXT, userId TEXT, mediaItemId TEXT, mediaItemType TEXT, duration REAL, currentTime REAL, isFinished INTEGER, ebookLocation TEXT, ebookProgress REAL, updatedAt TEXT)'
  )

  await run(
    'CREATE TABLE podcasts (id TEXT, title TEXT, author TEXT, feedURL TEXT, imageURL TEXT, description TEXT, language TEXT, explicit INTEGER, autoDownloadEpisodes INTEGER, maxEpisodesToKeep INTEGER, lastEpisodeCheck TEXT, genres TEXT)'
  )
  await run(
    'CREATE TABLE podcastEpisodes (id TEXT, podcastId TEXT, season TEXT, episode TEXT, episodeType TEXT, title TEXT, description TEXT, pubDate TEXT, publishedAt INTEGER, enclosureURL TEXT, enclosureSize INTEGER, enclosureType TEXT, audioFile TEXT, extraData TEXT, createdAt TEXT)'
  )
  await run(
    "INSERT INTO podcasts VALUES ('p1', 'Harbor Hours', 'Sam Host', 'https://example.org/harbor.xml', 'https://example.org/h.jpg', 'About harbors', 'en', 0, 1, 5, '2026-01-01 00:00:00', '[\"Books\"]')"
  )
  const episodeFile = JSON.stringify({ duration: 600, metadata: { path: '/media/shows/x/ep1.mp3', size: 2000 } })
  await run(
    `INSERT INTO podcastEpisodes VALUES ('e1', 'p1', '1', '1', 'full', 'First light', 'Notes', 'Thu, 01 Jan 2026 09:00:00 GMT', 1767258000000, 'https://example.org/ep1.mp3', 2000, 'audio/mpeg', '${episodeFile}', '{"guid":"harbor-1"}', ${ts}), ('e2', 'p1', NULL, NULL, NULL, 'Second tide', NULL, NULL, 1767344400000, 'https://example.org/ep2.mp3', NULL, 'audio/mpeg', NULL, NULL, ${ts})`
  )
  await run("INSERT INTO libraries VALUES ('lib1', 'Audiobooks', 'book'), ('lib2', 'Shows', 'podcast')")
  await run("INSERT INTO libraryFolders VALUES ('f1', '/media/books', 'lib1')")
  await run("INSERT INTO users VALUES ('u1', 'reader', '$2a$10$generatedhashgeneratedhashgeneratedhashgenera', 'root')")
  await run(
    `INSERT INTO libraryItems VALUES ('i1', 'lib1', 'b1', 'book', '/media/books/Harbor Signal', ${ts}), ('i2', 'lib1', 'b2', 'book', '/media/books/Orbit Notes', ${ts}), ('i3', 'lib1', 'b3', 'book', '/media/books/Empty', ${ts}), ('i4', 'lib2', 'p1', 'podcast', '/media/shows/x', ${ts})`
  )
  const audio = JSON.stringify([
    { index: 1, duration: 80, mimeType: 'audio/mpeg', metadata: { path: '/media/books/Harbor Signal/01.mp3', size: 1000, mtimeMs: 1767225600000 } },
    { index: 2, duration: 80, mimeType: 'audio/mpeg', metadata: { path: '/media/books/Harbor Signal/02.mp3', size: 1000 } },
    { index: 3, duration: 5, exclude: true, metadata: { path: '/media/books/Harbor Signal/extra.mp3' } }
  ])
  const epub = JSON.stringify({ metadata: { path: '/media/books/Orbit Notes/orbit.epub', size: 500 } })
  await run(
    `INSERT INTO books VALUES ('b1', 'Harbor Signal', 'A test', '2020', NULL, 'Example Press', 'Two tracks', NULL, 'B000TEST01', 'en', 0, 160, '["Sam Reader"]', '${audio}', NULL), ('b2', 'Orbit Notes', NULL, NULL, NULL, NULL, NULL, '9780000000002', NULL, 'en', 0, NULL, '[]', '[]', '${epub}'), ('b3', 'Empty', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 0, NULL, '[]', '[]', NULL)`
  )
  await run("INSERT INTO authors VALUES ('a1', 'Ada Example')")
  await run(`INSERT INTO bookAuthors VALUES ('ba1', 'b1', 'a1', ${ts}), ('ba2', 'b2', 'a1', ${ts})`)
  await run("INSERT INTO series VALUES ('s1', 'Signals')")
  await run("INSERT INTO bookSeries VALUES ('bs1', 'b1', 's1', '1')")
  await run(
    `INSERT INTO mediaProgresses VALUES ('m1', 'u1', 'b1', 'book', 160, 120, 0, NULL, 0, '2026-02-01 10:00:00'), ('m2', 'u1', 'b2', 'book', 0, 0, 0, 'epubcfi(/6/8)', 0.4, '2026-02-02 10:00:00'), ('m3', 'u1', 'e1', 'podcastEpisode', 600, 300, 0, NULL, 0, '2026-02-03 10:00:00')`
  )
  await db.close()
}

const sequelize = createSequelize()
initModels(sequelize)
const umzug = migrator(sequelize)
const dir = mkdtempSync(path.join(tmpdir(), 'lr-'))
const sourcePath = path.join(dir, 'source.sqlite')

beforeAll(async () => {
  await makeSource(sourcePath)
  await umzug.down({ to: 0 })
  await umzug.up()
})
afterAll(() => sequelize.close())

describe('Listening Room import', () => {
  it('reports what it would do on a dry run and writes nothing', async () => {
    const report = await importListeningRoom(sequelize, { sourcePath, dryRun: true })
    expect(report).toMatchObject({ dryRun: true, libraries: 2, users: 1, works: 2, editions: 2, files: 3, progress: 2, podcasts: 1, episodes: 2 })
    expect(report.skipped.map((s) => s.kind).sort()).toEqual(['libraryItem'])
    expect(await Work.count()).toBe(0)
    expect(await Library.count()).toBe(0)
  })

  it('imports works, files, people and progress', async () => {
    const report = await importListeningRoom(sequelize, { sourcePath })
    expect(report.works).toBe(2)

    const harbor = (await Work.findOne({ where: { title: 'Harbor Signal' } }))!
    expect(harbor.get('externalIds')).toEqual({ asin: 'B000TEST01' })
    const credits = await WorkContributor.findAll({ where: { workId: harbor.get('id') }, include: [{ model: Contributor, as: 'contributor' }] })
    expect(credits.map((c) => (c.get('contributor') as Contributor).get('name'))).toEqual(['Ada Example'])

    const audioHolding = (await Holding.findOne({
      include: [{ model: Edition, as: 'edition', where: { workId: harbor.get('id'), format: 'audiobook' } }]
    }))!
    const files = await File.findAll({ where: { holdingId: audioHolding.get('id') }, order: [['trackIndex', 'ASC']] })
    expect(files.map((f) => f.get('path'))).toEqual(['/media/books/Harbor Signal/01.mp3', '/media/books/Harbor Signal/02.mp3'])

    const user = (await User.findOne({ where: { username: 'reader' } }))!
    expect(user.get('role')).toBe('admin')
    const progress = await latestProgress(user.get('id') as string, audioHolding.get('id') as string)
    expect(progress!.get('positionSec')).toBe(120)
    expect(progress!.get('fraction')).toBeCloseTo(0.75)

    const orbit = (await Work.findOne({ where: { title: 'Orbit Notes' } }))!
    const ebookHolding = (await Holding.findOne({ include: [{ model: Edition, as: 'edition', where: { workId: orbit.get('id') } }] }))!
    const ebookProgress = await latestProgress(user.get('id') as string, ebookHolding.get('id') as string)
    expect(ebookProgress!.get('locator')).toBe('epubcfi(/6/8)')
    expect((await Library.findOne({ where: { type: 'books' } }))!.get('folders')).toEqual(['/media/books'])

    // Podcasts: the show with its keep rule, both episodes (one downloaded), the place in it, and
    // the account following it.
    expect(report).toMatchObject({ podcasts: 1, episodes: 2, episodeProgress: 1 })
    const show = (await Podcast.findOne({ where: { title: 'Harbor Hours' } }))!
    expect(show.get('feedUrl')).toBe('https://example.org/harbor.xml')
    expect(show.get('libraryId')).toBe((await Library.findOne({ where: { type: 'podcasts' } }))!.get('id'))
    expect(show.get('folder')).toBe('/media/shows/x')
    expect(show.get('autoDownload')).toBe(true)
    expect(show.get('keepEpisodes')).toBe(5)
    const episodes = await PodcastEpisode.findAll({ where: { podcastId: show.get('id') }, order: [['publishedAt', 'ASC']] })
    expect(episodes.map((e) => [e.get('title'), e.get('status'), e.get('guid')])).toEqual([
      ['First light', 'downloaded', 'harbor-1'],
      ['Second tide', 'new', 'https://example.org/ep2.mp3']
    ])
    expect(episodes[0].get('filePath')).toBe('/media/shows/x/ep1.mp3')
    const place = (await PodcastProgress.findOne({ where: { userId: user.get('id'), episodeId: episodes[0].get('id') } }))!
    expect(place.get('positionSec')).toBe(300)
    expect(await PodcastSubscription.count({ where: { userId: user.get('id'), podcastId: show.get('id') } })).toBe(1)
  })

  it('can run again without duplicating anything', async () => {
    const before = await Work.count()
    const report = await importListeningRoom(sequelize, { sourcePath })
    expect(report.works).toBe(0)
    expect(report.alreadyImported).toBeGreaterThan(0)
    expect(await Work.count()).toBe(before)
    expect(report.podcasts).toBe(0)
    expect(await PodcastEpisode.count()).toBe(2)
  })
})

describe('in-place upgrade on first start', () => {
  it('imports once, remembers it, and leaves later starts alone', async () => {
    await umzug.down({ to: 0 })
    await umzug.up()
    await upgradeFromListeningRoom(sequelize, sourcePath)
    expect(await Work.count()).toBe(2)
    expect(await Setting.findByPk('upgrade.listening-room')).not.toBeNull()
    await Work.destroy({ where: {} })
    // A second start doesn't import again, even though the books are gone.
    await upgradeFromListeningRoom(sequelize, sourcePath)
    expect(await Work.count()).toBe(0)
  })

  it('does nothing when the old database is missing', async () => {
    await umzug.down({ to: 0 })
    await umzug.up()
    await upgradeFromListeningRoom(sequelize, path.join(dir, 'nothing-here.sqlite'))
    expect(await Setting.findByPk('upgrade.listening-room')).toBeNull()
  })
})
