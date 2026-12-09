// Starts a throwaway Biblionox server with sample books for the browser tests.
// Needs the server and web app built first (npm run build).
import { mkdtempSync } from 'node:fs'
import process from 'node:process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeFixtures } from './fixtures.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const server = path.resolve(here, '../../server/dist')
const dir = mkdtempSync(path.join(tmpdir(), 'bnx-e2e-'))
process.env.DB_DIALECT = 'sqlite'
process.env.DB_STORAGE = path.join(dir, 'e2e.sqlite')
process.env.PORT ??= '4319'
process.env.WEB_DIR = path.resolve(here, '../dist')
process.env.METADATA_PROVIDERS = ''

const { createSequelize } = await import(path.join(server, 'db/index.js'))
const { migrateUp } = await import(path.join(server, 'db/migrate.js'))
const { initModels, Library, User } = await import(path.join(server, 'model/index.js'))
const { addWork } = await import(path.join(server, 'library/catalog.js'))
const { hashPassword } = await import(path.join(server, 'auth/index.js'))

const files = writeFixtures(dir)
const sequelize = createSequelize()
initModels(sequelize)
await migrateUp(sequelize)
await User.create({ username: 'reader', passwordHash: await hashPassword('turn the page'), role: 'admin' })
const lib = await Library.create({ name: 'Books', type: 'books', folders: [dir] })
const libraryId = lib.get('id')
const local = (paths, extra = {}) => [{ kind: 'local', libraryId, files: paths.map((p, i) => ({ path: p, ...extra, ...(extra.audio ? { trackIndex: i + 1, durationSec: 6 } : {}) })) }]
await addWork(sequelize, {
  title: 'The Lantern',
  contributors: [{ name: 'Ada Example', role: 'author' }],
  editions: [
    { format: 'ebook', holdings: local([files.epub]) },
    { format: 'physical', holdings: [{ kind: 'physical', room: 'Study', shelf: 'B3' }] }
  ]
})
await addWork(sequelize, { title: 'Harbor Notes', editions: [{ format: 'ebook', holdings: local([files.pdf]) }] })
await addWork(sequelize, { title: 'Tides', editions: [{ format: 'comic', holdings: local([files.cbz]) }] })
await addWork(sequelize, { title: 'Chorus', editions: [{ format: 'audiobook', holdings: local([files.track1, files.track2], { audio: true }) }] })
await sequelize.close()

await import(path.join(server, 'index.js'))
