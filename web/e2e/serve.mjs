// Starts a throwaway Biblionox server with sample books for the browser tests.
// Needs the server and web app built first (npm run build).
import { mkdtempSync } from 'node:fs'
import { createServer } from 'node:http'
import process from 'node:process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL, URL } from 'node:url'
import { keeperAlignment, writeFixtures, writeStarDict } from './fixtures.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const server = pathToFileURL(path.resolve(here, '../../server/dist') + path.sep)
const dir = mkdtempSync(path.join(tmpdir(), 'bnx-e2e-'))
process.env.DB_DIALECT = 'sqlite'
process.env.DB_STORAGE = path.join(dir, 'e2e.sqlite')
process.env.PORT ??= '4319'
process.env.WEB_DIR = path.resolve(here, '../dist')
process.env.METADATA_PROVIDERS = ''
// The shop and free-book rows would ask real websites; the home test answers for them instead.
process.env.DISCOVERY = 'off'
// The walkthrough would greet every test's new account; its own test asks for it.
process.env.WALKTHROUGH = 'off'
// The stand-in feed and site run on this machine.
process.env.ALLOW_PRIVATE_FETCH = 'on'
process.env.CACHE_DIR = path.join(dir, 'cache')
process.env.DICT_DIR = path.join(dir, 'dicts')
writeStarDict(process.env.DICT_DIR)

const { createSequelize } = await import(new URL('db/index.js', server))
const { migrateUp } = await import(new URL('db/migrate.js', server))
const { initModels, File, Library, Podcast, PodcastEpisode, ReadAlong, Room, Shelf, User } = await import(new URL('model/index.js', server))
const { encodePayload, inputKeyFor, audioFilesOf } = await import(new URL('readalong/store.js', server))
const { addWork } = await import(new URL('library/catalog.js', server))
const { hashPassword } = await import(new URL('auth/index.js', server))

const files = writeFixtures(dir)
const sequelize = createSequelize()
initModels(sequelize)
await migrateUp(sequelize)
await User.create({ username: 'reader', passwordHash: await hashPassword('turn the page'), role: 'admin' })
// Up Next and playlists belong to a person, so the listening tests sign in as someone else.
await User.create({ username: 'listener', passwordHash: await hashPassword('turn the page'), role: 'user' })
// Accounts of their own for the sign-in tests, so turning on two-step sign-in or kids mode doesn't touch the others.
await User.create({ username: 'guarded', passwordHash: await hashPassword('two steps please'), role: 'user' })
await User.create({ username: 'parent', passwordHash: await hashPassword('kids come first'), role: 'admin' })
// Its own account for the reader-extras tests, so their saved settings don't reach other tests.
await User.create({ username: 'lexi', passwordHash: await hashPassword('turn the page'), role: 'user' })
// The app saves the language it is shown in, which would follow a shared account into other tests.
await User.create({ username: 'ines', passwordHash: await hashPassword('turn the page'), role: 'user' })
// Its own account for challenges, impressions and podcast skips.
const pip = await User.create({ username: 'pip', passwordHash: await hashPassword('turn the page'), role: 'user' })
// For the tests that save settings or a place the others would run into.
await User.create({ username: 'quill', passwordHash: await hashPassword('turn the page'), role: 'user' })
const lib = await Library.create({ name: 'Books', type: 'books', folders: [dir] })
const libraryId = lib.get('id')
const local = (paths, extra = {}) => [
  { kind: 'local', libraryId, files: paths.map((p, i) => ({ path: p, ...(extra.audio ? { trackIndex: i + 1, durationSec: extra.audio } : {}) })) }
]
await addWork(sequelize, {
  title: 'The Lantern',
  contributors: [{ name: 'Ada Example', role: 'author' }],
  editions: [
    { format: 'ebook', holdings: local([files.epub]) },
    { format: 'physical', holdings: [{ kind: 'physical', room: 'Study', shelf: 'B3' }] }
  ]
})
// A print copy on a shelf of its own, for checking what is on it.
const loft = await Room.create({ name: 'Loft' })
const rack = await Shelf.create({ roomId: loft.get('id'), name: 'Rack', position: 0 })
await addWork(sequelize, { title: 'Harbor Notes', editions: [{ format: 'ebook', holdings: local([files.pdf]) }, { format: 'physical', holdings: [{ kind: 'physical', shelfId: rack.get('id') }] }] })
await addWork(sequelize, { title: 'Tides', editions: [{ format: 'comic', holdings: local([files.cbz]) }] })
await addWork(sequelize, { title: 'Gulls', editions: [{ format: 'comic', holdings: local([files.panels]) }] })
await addWork(sequelize, { title: 'Waves', editions: [{ format: 'comic', holdings: local([files.cbr]) }] })
// Turned into a CBZ for good by the file tools test.
await addWork(sequelize, { title: 'Kites', editions: [{ format: 'comic', holdings: local([files.convertible]) }] })
await addWork(sequelize, { title: 'Echo One', editions: [{ format: 'audiobook', holdings: local([files.echo1], { audio: 4 }) }] })
await addWork(sequelize, { title: 'Echo Two', editions: [{ format: 'audiobook', holdings: local([files.echo2], { audio: 4 }) }] })
await addWork(sequelize, { title: 'Chorus', editions: [{ format: 'audiobook', holdings: local([files.track1, files.track2], { audio: 6 }) }] })
// For recaps away from the EPUB reader: a PDF with text on three pages, and an audiobook with an ebook but no read-along.
await addWork(sequelize, { title: 'Mooring Notes', editions: [{ format: 'ebook', holdings: local([files.mooring]) }] })
await addWork(sequelize, { title: 'Slip Ledger', editions: [{ format: 'ebook', holdings: local([files.ledger]) }] })
await addWork(sequelize, {
  title: 'The Drift Net',
  editions: [
    { format: 'ebook', holdings: local([files.drift]) },
    { format: 'audiobook', holdings: local([files.driftAudio], { audio: 60 }) }
  ]
})
await addWork(sequelize, { title: 'Four Seabirds', editions: [{ format: 'ebook', holdings: local([files.picture]) }] })
await addWork(sequelize, { title: 'Umi no Asa', editions: [{ format: 'ebook', holdings: local([files.vertical]) }] })
// A book with a finished read-along, as if the alignment service had made it.
const keeper = await addWork(sequelize, {
  title: 'The Keeper',
  contributors: [{ name: 'Ada Example', role: 'author' }],
  editions: [
    { format: 'ebook', holdings: local([files.keeper]) },
    { format: 'audiobook', holdings: local([files.keeper1, files.keeper2], { audio: 150 }) }
  ]
})
const textFile = await File.findOne({ where: { path: files.keeper } })
const audioHoldingId = (await File.findOne({ where: { path: files.keeper1 } })).get('holdingId')
const audio = await audioFilesOf(audioHoldingId)
await ReadAlong.create({
  workId: keeper.get('id'),
  textFileId: textFile.get('id'),
  audioHoldingId,
  audioFileIds: audio.map((f) => f.get('id')),
  status: 'ready',
  language: 'en',
  model: 'quartznet15x5',
  inputKey: inputKeyFor(textFile, audio),
  progress: 1,
  stats: keeperAlignment().map.stats,
  data: encodePayload(keeperAlignment())
})
// A followed podcast with one downloaded episode and one that only lives on its (unreachable) host.
// The next check is far off, so the server never tries to fetch the made-up feed.
const show = await Podcast.create({
  feedUrl: 'https://podcasts.invalid/harbor.xml',
  feedHash: 'e2e'.padEnd(64, '0'),
  title: 'Harbor Hours',
  author: 'Sam Host',
  description: '<p>A show about <b>harbors</b>.</p>',
  categories: ['Books'],
  lastCheckedAt: new Date(),
  nextCheckAt: new Date(Date.now() + 365 * 24 * 3600_000)
})
const episode = (n, title, extra = {}, of = show) =>
  PodcastEpisode.create({ podcastId: of.get('id'), guid: `e2e-${n}`, guidHash: `e2e-${n}`.padEnd(64, '0'), title, publishedAt: new Date(Date.UTC(2026, 11, n)), enclosureUrl: `https://podcasts.invalid/${n}.mp3`, ...extra })
// A second show, whose own site has chapters and a transcript for its first episode.
const site = createServer((req, res) =>
  res.end(
    req.url === '/chapters.json'
      ? JSON.stringify({ version: '1.2.0', chapters: [{ startTime: 0, title: 'Opening' }, { startTime: 3, title: 'The lighthouse' }] })
      : 'WEBVTT\n\n00:00.000 --> 00:03.000\n<v Sam>Good morning, harbor.\n\n00:03.000 --> 00:06.000\nThe light is still on.\n'
  )
)
await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve))
const siteUrl = `http://127.0.0.1:${site.address().port}`
await episode(1, 'First light', { status: 'downloaded', filePath: files.track1, durationSec: 6, description: '<p>Notes for the first one.</p>' })
await episode(2, 'Second tide', { durationSec: 1800 })
const beacon = await Podcast.create({ feedUrl: 'https://podcasts.invalid/beacon.xml', feedHash: 'e2f'.padEnd(64, '0'), title: 'Beacon Talk', lastCheckedAt: new Date(), nextCheckAt: new Date(Date.now() + 365 * 24 * 3600_000) })
await episode(3, 'Keeping watch', { chaptersUrl: `${siteUrl}/chapters.json`, transcriptUrl: `${siteUrl}/transcript.vtt`, status: 'downloaded', filePath: files.track2, durationSec: 6 }, beacon)
for (const n of [4, 5, 6]) await episode(n, `Fog report ${n - 3}`, { durationSec: 600 }, beacon)
const { PodcastSubscription } = await import(new URL('model/index.js', server))
const reader = await User.findOne({ where: { username: 'reader' } })
for (const s of [show, beacon]) await PodcastSubscription.create({ userId: reader.get('id'), podcastId: s.get('id') })
await PodcastSubscription.create({ userId: pip.get('id'), podcastId: beacon.get('id') })
// Read the books' text now, so search inside books works without waiting for the indexing job.
const { filesToIndex, indexFile } = await import(new URL('search/indexer.js', server))
for (const f of await filesToIndex(100)) await indexFile(sequelize, f)
// One unread notification for the bell.
const { publish } = await import(new URL('notify/index.js', server))
await publish({ event: 'request.ready', title: 'Requested book ready', body: 'The Lantern is now in Books.', userIds: [reader.get('id')], link: '#/library' })
await sequelize.close()

// A stand-in AI service for recaps: it answers from the passage it is sent and nothing else.
const ai = createServer((req, res) => {
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    const user = JSON.parse(body).messages[1].content
    const passage = user.slice(user.indexOf('PASSAGE:'))
    const bell = passage.includes('harbor bell')
    const answer = {
      part: bell ? 'The harbor bell rang twice.' : 'The lantern story went quietly on.',
      story: bell ? 'After a quiet start, the harbor bell rang.' : 'A quiet lantern story has begun.',
      entries: [{ name: 'The lantern', kind: 'term', aliases: [], note: 'The story is about it.' }, ...(bell ? [{ name: 'The harbor bell', kind: 'place', aliases: [], note: 'It rang twice.' }] : [])]
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }))
  })
})
await new Promise((resolve) => ai.listen(0, '127.0.0.1', resolve))
process.env.AI_URL = `http://127.0.0.1:${ai.address().port}/v1`
process.env.AI_MODEL = 'stand-in'
process.env.AI_PART_CHARS = '1500'

await import(new URL('index.js', server))
