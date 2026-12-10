// Sets up a demo server: downloads public-domain books into a folder, adds them as a library,
// and creates a read-only demo account.
// Usage: [DEMO_ADMIN=user:password] node server/dist/cli/demo.js <folder for the books> [--only <n>]
// Uses the same DB_* settings as the server. Safe to run again: books already there are kept.
import { createWriteStream, existsSync, mkdirSync, renameSync } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { hashPassword } from '../auth/index.js'
import { createSequelize, readDbConfig } from '../db/index.js'
import { migrateUp } from '../db/migrate.js'
import { scanLibrary } from '../library/scan.js'
import { initModels, Library, User } from '../model/index.js'
import { DEMO_BOOKS, type DemoBook } from './demo-books.js'

const args = process.argv.slice(2)
const folder = args.find((a) => !a.startsWith('--'))
const onlyAt = args.indexOf('--only')
const only = onlyAt >= 0 ? Number(args[onlyAt + 1]) : undefined
if (!folder || !path.isAbsolute(folder)) {
  console.error('Usage: demo <full path of a folder for the books> [--only <number of books>]')
  process.exit(2)
}
const [demoUser, demoPassword] = (process.env.DEMO_LOGIN ?? 'demo:demo').split(':')

async function download(url: string, to: string) {
  if (existsSync(to)) return false
  mkdirSync(path.dirname(to), { recursive: true })
  const res = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': 'Biblionox demo setup' } })
  if (!res.ok || !res.body) throw new Error(`${url} answered ${res.status}`)
  const part = `${to}.part`
  await pipeline(Readable.fromWeb(res.body as never), createWriteStream(part))
  renameSync(part, to)
  return true
}

/** LibriVox recordings live on the Internet Archive; its file list gives the MP3 tracks. */
async function librivoxTracks(book: DemoBook): Promise<{ url: string; name: string }[]> {
  const meta = (await (await fetch(`https://archive.org/metadata/${book.archiveId}`)).json()) as { files?: { name: string; format?: string }[] }
  const tracks = (meta.files ?? []).filter((f) => f.format === '64Kbps MP3' || (f.name.endsWith('_64kb.mp3') && !f.name.includes('sample')))
  if (!tracks.length) throw new Error(`No MP3 tracks found for ${book.title}`)
  return tracks.sort((a, b) => a.name.localeCompare(b.name)).map((f) => ({ url: `https://archive.org/download/${book.archiveId}/${encodeURIComponent(f.name)}`, name: f.name }))
}

const books = DEMO_BOOKS.slice(0, only ?? DEMO_BOOKS.length)
let fetched = 0
const failed: string[] = []
for (const book of books) {
  const dir = path.join(folder, book.author, book.title)
  try {
    if (book.kind === 'ebook') {
      if (await download(book.url!, path.join(dir, `${book.title}.epub`))) fetched++
    } else {
      for (const t of await librivoxTracks(book)) if (await download(t.url, path.join(dir, t.name))) fetched++
    }
    console.log(`  ${book.kind === 'ebook' ? 'Ebook' : 'Audiobook'}: ${book.title}`)
  } catch (err) {
    failed.push(`${book.title}: ${err instanceof Error ? err.message : String(err)}`)
  }
}

const sequelize = createSequelize(readDbConfig())
initModels(sequelize)
await migrateUp(sequelize)
const [library] = await Library.findOrCreate({ where: { name: 'Public domain' }, defaults: { name: 'Public domain', type: 'books', folders: [folder] } })
const report = await scanLibrary(sequelize, library.get('id') as string)
const user = await User.findOne({ where: { username: demoUser } })
if (!user) await User.create({ username: demoUser, role: 'guest', passwordHash: await hashPassword(demoPassword) })
// DEMO_ADMIN ("user:password") creates the admin too, so a freshly wiped demo never shows the
// first-run screen to visitors. Pass it to this command only, not to the server.
const [adminUser, adminPassword] = (process.env.DEMO_ADMIN ?? '').split(':')
if (adminUser && adminPassword && !(await User.findOne({ where: { username: adminUser } }))) {
  await User.create({ username: adminUser, role: 'admin', passwordHash: await hashPassword(adminPassword) })
}
await sequelize.close()

console.log(`Downloaded ${fetched} files; the library has ${report.added} new and ${report.known} known books. Demo account: ${demoUser}.`)
for (const p of [...failed, ...report.problems]) console.warn(`  Problem: ${p}`)
if (failed.length === books.length) process.exit(1)
