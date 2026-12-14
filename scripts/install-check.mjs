// Follows docs/install.md and docs/upgrade-from-listening-room.md against a real server, to show
// that a fresh install and a Listening Room upgrade both work from the docs alone.
//
//   node scripts/install-check.mjs --image biblionox:ci   # runs the Docker image, as the docs do
//   node scripts/install-check.mjs --local                # runs server/dist from this checkout
//
// In Docker mode the folders are mounted at the paths the docs use (/books, /audiobooks,
// /listening-room). Locally the server sees the temporary folders under their own paths.
import { spawn, execFileSync } from 'node:child_process'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import bcrypt from 'bcryptjs'
import sqlite3 from 'sqlite3'
import { epub, wav } from '../web/e2e/fixtures.mjs'

const args = process.argv.slice(2)
const local = args.includes('--local')
const image = args[args.indexOf('--image') + 1]
const rollbackIndex = args.indexOf('--rollback-image')
const rollbackImage = rollbackIndex < 0 ? undefined : args[rollbackIndex + 1]
if ((!local && (!image || image.startsWith('--'))) || (rollbackIndex >= 0 && (local || !rollbackImage || rollbackImage.startsWith('--')))) {
  console.error('Usage: install-check.mjs --image <docker image> [--rollback-image <prior image>] | --local')
  process.exit(2)
}
const root = mkdtempSync(path.join(tmpdir(), 'install-check-'))
chmodSync(root, 0o777)
let port = 3400

function dir(...parts) {
  const d = path.join(root, ...parts)
  mkdirSync(d, { recursive: true })
  // The image runs as an unprivileged user; let it write the data folders it is given.
  chmodSync(d, 0o777)
  return d
}

/** Starts a server with the given environment and mounts ({ host, at, readOnly }). Returns its address and a stop function. */
async function start(name, env, mounts, selectedImage = image) {
  const p = port++
  const seen = (m) => (local ? m.host : m.at)
  let stop
  let logs
  if (local) {
    let out = ''
    const child = spawn(process.execPath, ['server/dist/index.js'], {
      env: { ...process.env, PORT: String(p), DB_DIALECT: 'sqlite', DB_STORAGE: path.join(mounts.find((m) => m.at === '/data').host, 'biblionox.db'), ...env },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (out += d))
    logs = () => out
    stop = async () => {
      child.kill()
      await new Promise((r) => child.once('exit', r))
    }
  } else {
    name = `bnx-${path.basename(root)}-${name}`.toLowerCase()
    const run = ['run', '-d', '--pull', 'never', '--name', name, '-p', `127.0.0.1:${p}:3333`]
    for (const [k, v] of Object.entries(env)) run.push('-e', `${k}=${v}`)
    for (const m of mounts) run.push('-v', `${m.host}:${m.at}${m.readOnly ? ':ro' : ''}`)
    execFileSync('docker', [...run, selectedImage], { stdio: 'inherit' })
    logs = () => execFileSync('docker', ['logs', name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    stop = async () => {
      execFileSync('docker', ['stop', name], { stdio: 'ignore' })
      execFileSync('docker', ['rm', '-v', name], { stdio: 'ignore' })
    }
  }
  const base = `http://127.0.0.1:${p}`
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(`${base}/healthz`)).ok) break
    } catch {
      // Not up yet.
    }
    if (i > 60) {
      const error = new Error(`${name} didn't start:\n${logs()}`)
      await stop()
      throw error
    }
    await new Promise((r) => setTimeout(r, 1000))
  }
  return { base, seen, stop, logs }
}

function client(base) {
  let token
  const send = (method, url, body, headers = {}) => fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined
  })
  const call = async (method, url, body) => {
    const res = await send(method, url, body)
    const text = await res.text()
    if (!res.ok) throw new Error(`${method} ${url} answered ${res.status}: ${text}`)
    return text ? JSON.parse(text) : null
  }
  return { call, send, setToken: (t) => (token = t) }
}

function check(ok, what) {
  if (!ok) throw new Error(`Failed: ${what}`)
  console.log(`  ok: ${what}`)
}

async function until(what, fn) {
  for (let i = 0; i < 60; i++) {
    const value = await fn()
    if (value) return value
    await new Promise((r) => setTimeout(r, 1000))
  }
  throw new Error(`Timed out waiting for ${what}`)
}

/** docs/install.md: start, create the first admin, add a library, see its books, connect a device. */
async function freshInstall() {
  console.log('Fresh install (docs/install.md)')
  const books = dir('fresh', 'books')
  mkdirSync(path.join(books, 'Ada Example', 'The Lantern'), { recursive: true })
  writeFileSync(path.join(books, 'Ada Example', 'The Lantern', 'The Lantern.epub'), epub())
  const mounts = [
    { host: dir('fresh', 'data'), at: '/data' },
    { host: books, at: '/books' }
  ]
  const server = await start('fresh-install', { PUBLIC_URL: 'http://books.local:3333', SECRETS_KEY: 'install-check-secret-key' }, mounts)
  try {
    const api = client(server.base)
    check((await api.call('GET', '/api/v2/setup')).needed === true, 'a new server asks for its first admin')
    const { token } = await api.call('POST', '/api/v2/setup', { username: 'owner', password: 'a-long-password' })
    api.setToken(token)
    check((await api.call('GET', '/api/v2/setup')).needed === false, 'the first-run screen is gone once the admin exists')
    const lib = await api.call('POST', '/api/v2/admin/libraries', { name: 'Books', type: 'books', folders: [server.seen(mounts[1])] })
    check(Boolean(lib.scanJobId), 'adding a library starts reading its folder')
    const found = await until('the library to show its book', async () => (await api.call('GET', '/api/v2/works')).works.find((w) => w.title === 'The Lantern'))
    check(Boolean(found), 'the book in the folder appears in the library')
    await api.call('POST', '/api/v2/admin/users', { username: 'friend', password: 'another-password', role: 'guest' })
    const friend = client(server.base)
    friend.setToken((await friend.call('POST', '/api/v2/login', { username: 'friend', password: 'another-password' })).token)
    check((await friend.call('GET', '/api/v2/works')).total === 1, 'a second account signs in and sees the library')
    const device = await api.call('POST', '/api/v2/devices', { kind: 'opds' })
    check(JSON.stringify(device.setup).includes('http://books.local:3333/'), 'device links use PUBLIC_URL')
  } catch (err) {
    console.error(server.logs())
    throw err
  } finally {
    await server.stop()
  }
}

/** A small Listening Room database: one audiobook library, one account, one book with progress. */
async function listeningRoomDb(file, folder) {
  const db = new sqlite3.Database(file)
  const run = (sql, params = []) => new Promise((resolve, reject) => db.run(sql, params, (err) => (err ? reject(err) : resolve())))
  for (const sql of [
    // Like a real Listening Room database, which keeps a write-ahead log.
    'PRAGMA journal_mode=WAL',
    'CREATE TABLE libraries (id TEXT, name TEXT, mediaType TEXT)',
    'CREATE TABLE libraryFolders (id TEXT, path TEXT, libraryId TEXT)',
    'CREATE TABLE users (id TEXT, username TEXT, pash TEXT, type TEXT)',
    'CREATE TABLE libraryItems (id TEXT, libraryId TEXT, mediaId TEXT, mediaType TEXT, path TEXT, createdAt TEXT)',
    'CREATE TABLE books (id TEXT, title TEXT, subtitle TEXT, publishedYear TEXT, publishedDate TEXT, publisher TEXT, description TEXT, isbn TEXT, asin TEXT, language TEXT, abridged INTEGER, duration REAL, narrators TEXT, audioFiles TEXT, ebookFile TEXT)',
    'CREATE TABLE authors (id TEXT, name TEXT)',
    'CREATE TABLE bookAuthors (id TEXT, bookId TEXT, authorId TEXT, createdAt TEXT)',
    'CREATE TABLE series (id TEXT, name TEXT)',
    'CREATE TABLE bookSeries (id TEXT, bookId TEXT, seriesId TEXT, sequence TEXT)',
    'CREATE TABLE mediaProgresses (id TEXT, userId TEXT, mediaItemId TEXT, mediaItemType TEXT, duration REAL, currentTime REAL, isFinished INTEGER, ebookLocation TEXT, ebookProgress REAL, updatedAt TEXT)'
  ])
    await run(sql)
  const bookDir = `${folder}/Harbor Signal`
  const audio = [1, 2].map((i) => ({ index: i, duration: 4, mimeType: 'audio/wav', metadata: { path: `${bookDir}/0${i}.wav`, size: 64044 } }))
  await run("INSERT INTO libraries VALUES ('lib1', 'Audiobooks', 'book')")
  await run("INSERT INTO libraryFolders VALUES ('f1', ?, 'lib1')", [folder])
  await run("INSERT INTO users VALUES ('u1', 'listener', ?, 'root')", [bcrypt.hashSync('old-password', 10)])
  await run("INSERT INTO libraryItems VALUES ('i1', 'lib1', 'b1', 'book', ?, '2026-01-01 00:00:00')", [bookDir])
  await run("INSERT INTO books VALUES ('b1', 'Harbor Signal', NULL, '2020', NULL, NULL, NULL, NULL, NULL, 'en', 0, 8, '[]', ?, NULL)", [JSON.stringify(audio)])
  await run("INSERT INTO authors VALUES ('a1', 'Sam Example')")
  await run("INSERT INTO bookAuthors VALUES ('ba1', 'b1', 'a1', '2026-01-01 00:00:00')")
  await run("INSERT INTO mediaProgresses VALUES ('m1', 'u1', 'b1', 'book', 8, 6, 0, NULL, 0, '2026-02-01 10:00:00')")
  await new Promise((r) => db.close(r))
}

/** docs/upgrade-from-listening-room.md: same media paths, the old database mounted read-only. */
async function upgrade() {
  console.log('Upgrade from Listening Room (docs/upgrade-from-listening-room.md)')
  const audiobooks = dir('upgrade', 'audiobooks')
  const config = dir('upgrade', 'listening-room-config-copy')
  const mounts = [
    { host: dir('upgrade', 'data'), at: '/data' },
    { host: config, at: '/listening-room', readOnly: true },
    { host: audiobooks, at: '/audiobooks' }
  ]
  const at = (m) => (local ? m.host : m.at)
  mkdirSync(path.join(audiobooks, 'Harbor Signal'), { recursive: true })
  for (const i of [1, 2]) writeFileSync(path.join(audiobooks, 'Harbor Signal', `0${i}.wav`), wav(4))
  // Listening Room saw the audiobooks at the same path Biblionox will.
  await listeningRoomDb(path.join(config, 'database.sqlite'), at(mounts[2]))
  const env = { PUBLIC_URL: 'http://books.local:3333', SECRETS_KEY: 'install-check-secret-key', LISTENING_ROOM_DB: `${at(mounts[1])}/database.sqlite` }

  let server = await start('upgrade', env, mounts)
  try {
    check(/Upgrade finished: 1 libraries, 1 accounts, 1 books, 1 progress entries/.test(server.logs()), 'the log reports the upgrade')
    const api = client(server.base)
    check((await api.call('GET', '/api/v2/setup')).needed === false, 'no first-admin screen after an upgrade')
    api.setToken((await api.call('POST', '/api/v2/login', { username: 'listener', password: 'old-password' })).token)
    console.log('  ok: the Listening Room account signs in with its old password')
    const libs = (await api.call('GET', '/api/v2/admin/libraries')).libraries
    check(libs.length === 1 && libs[0].folders[0] === at(mounts[2]), 'the library keeps its folder')
    const cont = (await api.call('GET', '/api/v2/continue')).works
    check(cont.some((w) => w.title === 'Harbor Signal'), 'listening progress came over (the book is in Continue)')
    const legacy = await fetch(`${server.base}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'listener', password: 'old-password' })
    })
    check(legacy.ok, 'apps made for Listening Room can still sign in')
    const { jobId } = await api.call('POST', `/api/v2/admin/libraries/${libs[0].id}/scan`)
    const job = await until('the scan to finish', async () =>
      (await api.call('GET', '/api/v2/jobs')).jobs.find((j) => j.id === jobId && !['queued', 'running'].includes(j.status))
    )
    check(job.status === 'done', 'the scan finishes')
    check((await api.call('GET', '/api/v2/works')).total === 1, 'scanning the library again adds no duplicates')
  } catch (err) {
    console.error(server.logs())
    throw err
  } finally {
    await server.stop()
  }

  server = await start('upgrade-again', env, mounts)
  try {
    check(/already done/.test(server.logs()), 'the upgrade runs only once')
  } finally {
    await server.stop()
  }
}

async function rollback(priorImage) {
  console.log('Restore and roll back a SQLite installation')
  const oldData = dir('rollback', 'original')
  const snapshot = dir('rollback', 'snapshot')
  const candidateData = dir('rollback', 'candidate')
  const restored = dir('rollback', 'restored')
  const books = dir('rollback', 'books')
  const privateBooks = dir('rollback', 'private-books')
  writeFileSync(path.join(books, 'The Lantern.epub'), epub())
  writeFileSync(path.join(privateBooks, 'Restricted.wav'), wav(4))
  const mounts = (data) => [{ host: data, at: '/data' }, { host: books, at: '/books', readOnly: true }, { host: privateBooks, at: '/restricted', readOnly: true }]
  const env = { PUBLIC_URL: 'http://books.local:3333', SECRETS_KEY: 'rollback-fixture-secret-key' }
  const owner = { username: 'rollback-owner', password: 'owner-fixture-password' }
  const reader = { username: 'rollback-reader', password: 'reader-fixture-password' }
  let workId
  const login = async (server, credentials) => {
    const api = client(server.base)
    api.setToken((await api.call('POST', '/api/v2/login', credentials)).token)
    return api
  }
  const verify = async (server) => {
    const admin = await login(server, owner)
    check((await admin.call('GET', '/api/v2/admin/libraries')).libraries.length === 2, 'admin can access both restored libraries')
    const member = await login(server, reader)
    const visible = await member.call('GET', '/api/v2/works')
    check(visible.total === 1 && visible.works[0].id === workId, 'member grants still exclude the private library')
    const continued = await member.call('GET', '/api/v2/continue')
    check(continued.works.some((w) => w.id === workId), 'reading progress is retained')
    const work = await member.call('GET', `/api/v2/works/${workId}`)
    const file = work.editions?.flatMap((edition) => edition.holdings).flatMap((holding) => holding.files)[0]
    check(Boolean(file?.url), 'media link still resolves to a holding')
    const media = await member.send('GET', file.url, undefined, { Range: 'bytes=0-3' })
    check(media.status === 206 && (await media.arrayBuffer()).byteLength === 4, 'restored media can be read from its original mount')
  }

  const original = await start('rollback-prior', env, mounts(oldData), priorImage)
  try {
    const admin = client(original.base)
    admin.setToken((await admin.call('POST', '/api/v2/setup', owner)).token)
    await admin.call('POST', '/api/v2/admin/libraries', { name: 'Books', type: 'books', folders: ['/books'] })
    await admin.call('POST', '/api/v2/admin/libraries', { name: 'Private', type: 'audiobooks', folders: ['/restricted'] })
    const libraries = (await admin.call('GET', '/api/v2/admin/libraries')).libraries
    const allowed = libraries.find((library) => library.name === 'Books')
    await admin.call('POST', '/api/v2/admin/users', { ...reader, role: 'user', access: { allLibraries: false, libraryIds: [allowed.id] } })
    const works = await until('both fixture libraries to be scanned', async () => {
      const list = await admin.call('GET', '/api/v2/works')
      return list.total === 2 && list.works
    })
    workId = works.find((work) => work.title === 'The Lantern').id
    const member = await login(original, reader)
    const detail = await member.call('GET', `/api/v2/works/${workId}`)
    await member.call('POST', '/api/v2/progress', { holdingId: detail.editions[0].holdings[0].id, fraction: 0.3, locator: 'epubcfi(/6/2)' })
  } finally {
    await original.stop()
  }
  cpSync(oldData, snapshot, { recursive: true })
  cpSync(snapshot, candidateData, { recursive: true })
  const candidate = await start('rollback-candidate', env, mounts(candidateData))
  try {
    await verify(candidate)
    const admin = await login(candidate, owner)
    await admin.call('POST', '/api/v2/admin/users', { username: 'candidate-only', password: 'candidate-fixture-password', role: 'guest' })
  } finally {
    await candidate.stop()
  }
  cpSync(snapshot, restored, { recursive: true })
  const previous = await start('rollback-restored', env, mounts(restored), priorImage)
  try {
    await verify(previous)
    const admin = await login(previous, owner)
    const { users } = await admin.call('GET', '/api/v2/admin/users')
    check(users.every((user) => user.username !== 'candidate-only'), 'rollback restored the untouched pre-upgrade snapshot')
  } finally {
    await previous.stop()
  }
}

if (local && !existsSync('server/dist/index.js')) {
  console.error('Build the server first: npm run build')
  process.exit(2)
}
await freshInstall()
await upgrade()
if (rollbackImage) await rollback(rollbackImage)
console.log('Fresh install and upgrade both work as the docs describe.')
