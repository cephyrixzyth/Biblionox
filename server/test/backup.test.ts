import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { gunzipSync, createGzip } from 'node:zlib'
import request from 'supertest'
import { QueryTypes, type Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { createSequelize } from '../src/db/index.js'
import { migrator } from '../src/db/migrate.js'
import { BACKUP_JOB, backupPath, backupSettings, checkBackup, defineBackupJobs, deleteBackup, listBackups, makeBackup, nextBackupAt, saveBackupSettings, scheduleBackups } from '../src/housekeeping/backup.js'
import { readTar, writeTar } from '../src/housekeeping/tar.js'
import { JobQueue } from '../src/jobs/queue.js'
import { addWork } from '../src/library/catalog.js'
import { ActivityEvent, Edition, Job, Library, Setting, User } from '../src/model/index.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

let db: Sequelize
let app: ReturnType<typeof createApp>
let queue: JobQueue
let admin: Awaited<ReturnType<typeof userWithToken>>
let reader: Awaited<ReturnType<typeof userWithToken>>
let dir: string
const saved = { ...process.env }

beforeAll(async () => {
  dir = tempDir('backup')
  process.env.BACKUP_DIR = path.join(dir, 'backups')
  process.env.COVERS_DIR = path.join(dir, 'covers')
  process.env.MEDIA_DIR = path.join(dir, 'media')
  db = await freshDatabase()
  queue = new JobQueue()
  defineBackupJobs(queue, db)
  app = createApp(db, { queue })
  admin = await userWithToken('keeper')
  reader = await userWithToken('reader', 'user')
})
afterAll(async () => {
  process.env = saved
  await db.close()
})

describe('the archive a backup is packed in', () => {
  it('gives back what went in, whatever the pieces it is read in', async () => {
    const file = path.join(tempDir('tar'), 'x')
    writeFileSync(file, Buffer.alloc(1300, 7))
    const parts: Buffer[] = []
    for await (const c of writeTar([{ name: 'a.txt', from: Buffer.from('hello') }, { name: 'covers/x', from: file }, { name: 'empty', from: Buffer.alloc(0) }])) parts.push(c)
    const whole = Buffer.concat(parts)
    expect(whole.length % 512).toBe(0)
    const got: Record<string, string> = {}
    async function* pieces() {
      for (let at = 0; at < whole.length; at += 333) yield whole.subarray(at, at + 333)
    }
    await readTar(pieces(), async (e) => {
      got[e.name] = ''
      return (c) => void (got[e.name] += c.toString('latin1'))
    })
    expect(got['a.txt']).toBe('hello')
    expect(got['covers/x']).toBe('\x07'.repeat(1300))
    expect(got.empty).toBe('')
    whole[3] ^= 1
    await expect(readTar(pieces(), async () => null)).rejects.toThrow(/damaged/)
    await expect(readTar((async function* () { yield whole.subarray(0, 700) })(), async () => null)).rejects.toThrow()
  })
})

describe('when a backup is due', () => {
  it('works out the next time from the schedule', () => {
    const now = new Date(2026, 5, 10, 12, 0) // a Wednesday
    expect(nextBackupAt({ schedule: 'off', hour: 3, keep: 7 }, now)).toBeNull()
    expect(nextBackupAt({ schedule: 'daily', hour: 3, keep: 7 }, now)).toEqual(new Date(2026, 5, 11, 3))
    expect(nextBackupAt({ schedule: 'daily', hour: 13, keep: 7 }, now)).toEqual(new Date(2026, 5, 10, 13))
    expect(nextBackupAt({ schedule: 'weekly', hour: 3, keep: 7 }, now)).toEqual(new Date(2026, 5, 14, 3))
  })

  it('keeps exactly one waiting run, moves it when the schedule changes and drops it when off', async () => {
    const waiting = () => Job.findAll({ where: { type: BACKUP_JOB, status: 'queued' } })
    await saveBackupSettings({ schedule: 'daily', hour: 4 }, queue)
    await scheduleBackups(queue)
    expect(await waiting()).toHaveLength(1)
    await saveBackupSettings({ hour: 5 }, queue)
    const [job] = await waiting()
    expect(new Date(job.get('runAfter') as Date).getHours()).toBe(5)
    await saveBackupSettings({ schedule: 'off' }, queue)
    expect(await waiting()).toHaveLength(0)
    await expect(saveBackupSettings({ keep: 0 })).rejects.toThrow(/keep/)
    await expect(saveBackupSettings({ hour: 24 })).rejects.toThrow(/hour/)
    await expect(saveBackupSettings({ schedule: 'hourly' })).rejects.toThrow()
  })
})

// On a database server each backup starts a program of its own, which takes a few seconds.
describe('backups', { timeout: 120_000 }, () => {
  it('holds every row of every table as it was, whatever the database', async () => {
    const lib = await Library.create({ name: 'Books', type: 'books', folders: ['/books'], settings: { template: '{author}/{title}', joinBooks: false } })
    const work = await addWork(db, {
      title: 'Años de niebla 📚',
      description: "It's \"quoted\"\nand \\ slashed",
      contributors: [{ name: 'Ada Rowe', role: 'author' }],
      series: [{ name: 'Tides', position: '1.5' }],
      editions: [
        { format: 'ebook', holdings: [{ kind: 'local', libraryId: lib.get('id') as string, files: [{ path: '/books/brass.epub', size: 5_000_000_000 }] }] },
        { format: 'audiobook', holdings: [{ kind: 'local', libraryId: lib.get('id') as string, files: [{ path: '/books/brass.m4b', size: 20 }] }] }
      ]
    })
    const [one, two] = await Edition.findAll({ where: { workId: work.get('id') } })
    await one.update({ linkedEditionId: two.get('id') })
    const { name } = await makeBackup(db)
    const file = path.join(dir, 'whole.db')
    const chunks: Buffer[] = []
    await readTar((async function* () { yield gunzipSync(readFileSync(backupPath(name))) })(), async (e) => (e.name === 'biblionox.db' ? (c) => void chunks.push(Buffer.from(c)) : null))
    writeFileSync(file, Buffer.concat(chunks))
    const kept = createSequelize({ dialect: 'sqlite', storage: file })
    const all = async <T>(sql: string) => (await kept.query(sql, { type: QueryTypes.SELECT })) as T[]
    const models = Object.values(db.models)
    expect(models.length).toBeGreaterThan(50)
    for (const m of models) {
      const [{ n }] = await all<{ n: number }>(`SELECT COUNT(*) AS n FROM \`${m.getTableName() as string}\``)
      expect(n, String(m.getTableName())).toBe(await m.count())
    }
    const [w] = await all<Record<string, unknown>>(`SELECT * FROM works WHERE id = '${work.get('id')}'`)
    expect(w).toMatchObject({ title: work.get('title'), description: work.get('description') })
    // As the database has it: some keep whole seconds.
    expect(new Date(w.createdAt as string)).toEqual((await work.reload()).get('createdAt'))
    expect(JSON.parse((await all<{ settings: string }>('SELECT settings FROM libraries'))[0].settings)).toEqual(lib.get('settings'))
    expect((await all<{ size: number }>('SELECT size FROM files ORDER BY size DESC'))[0].size).toBe(5_000_000_000)
    expect((await all<{ l: string }>(`SELECT linkedEditionId AS l FROM editions WHERE id = '${one.get('id')}'`))[0].l).toBe(two.get('id'))
    expect(await all('PRAGMA foreign_key_check')).toEqual([])
    expect(await all('SELECT name FROM schema_migrations ORDER BY name')).toEqual((await migrator(db).executed()).map((x) => ({ name: x.name })).sort((a, b) => (a.name < b.name ? -1 : 1)))
    await kept.close()
    await deleteBackup(name)
  })

  it('says why when the database server cannot be copied', async (ctx) => {
    if (db.getDialect() === 'sqlite') ctx.skip()
    const before = process.env.DB_NAME
    process.env.DB_NAME = 'no-such-database'
    try {
      await expect(makeBackup(db)).rejects.toThrow(/could not be copied: ./)
    } finally {
      process.env.DB_NAME = before
    }
    expect(readdirSync(process.env.BACKUP_DIR!).filter((n) => n.startsWith('.'))).toEqual([])
  })

  it('packs the database and the uploaded covers, and checks that they open', async () => {
    mkdirSync(process.env.COVERS_DIR!, { recursive: true })
    writeFileSync(path.join(process.env.COVERS_DIR!, 'one.jpg'), 'picture')
    // A recording is kept; one still coming in is not.
    mkdirSync(process.env.MEDIA_DIR!, { recursive: true })
    for (const f of ['said.mp3', '.coming.in']) writeFileSync(path.join(process.env.MEDIA_DIR!, f), 'x')
    const { name, covers } = await makeBackup(db)
    expect(covers).toBe(1)
    const packed: string[] = []
    await readTar(Readable.from([gunzipSync(readFileSync(backupPath(name)))]), async (e) => (packed.push(e.name), null))
    expect(packed.filter((n) => n.startsWith('media/'))).toEqual(['media/said.mp3'])
    expect(await checkBackup(name, db)).toMatchObject({ ok: true, problem: null, accounts: 2, covers: 1 })
    // Nothing is left lying about, and what is inside is a real database.
    expect(readdirSync(process.env.BACKUP_DIR!)).toEqual([name])
    const out = path.join(dir, 'restored.db')
    const chunks: Buffer[] = []
    await readTar((async function* () { yield gunzipSync(readFileSync(backupPath(name))) })(), async (e) => (e.name === 'biblionox.db' ? (c) => void chunks.push(Buffer.from(c)) : null))
    writeFileSync(out, Buffer.concat(chunks))
    const restored = createSequelize({ dialect: 'sqlite', storage: out })
    expect((await restored.query('SELECT username FROM users ORDER BY username'))[0]).toEqual([{ username: 'keeper' }, { username: 'reader' }])
    await restored.close()
  })

  it('keeps the last few and deletes nothing else', async () => {
    await saveBackupSettings({ keep: 2 })
    writeFileSync(path.join(process.env.BACKUP_DIR!, 'my-notes.txt'), 'keep me')
    const names = []
    for (const minute of [1, 2, 3]) names.push((await makeBackup(db, new Date(2027, 0, 1, 3, minute))).name)
    expect((await listBackups()).map((b) => b.name)).toEqual([names[2], names[1]])
    expect(existsSync(path.join(process.env.BACKUP_DIR!, 'my-notes.txt'))).toBe(true)
    // Two in the same second don't overwrite each other.
    const again = await makeBackup(db, new Date(2027, 0, 1, 3, 3))
    expect(again.name).not.toBe(names[2])
  })

  it('says what is wrong with a backup that is damaged, strange or too new', async () => {
    const pack = async (name: string, sources: Parameters<typeof writeTar>[0]) => pipeline(Readable.from(writeTar(sources)), createGzip(), createWriteStream(path.join(process.env.BACKUP_DIR!, name)))
    const good = readFileSync(backupPath((await makeBackup(db)).name))
    writeFileSync(path.join(process.env.BACKUP_DIR!, 'biblionox-20200101-000001.tar.gz'), good.subarray(0, good.length / 2))
    expect(await checkBackup('biblionox-20200101-000001.tar.gz', db)).toMatchObject({ ok: false, problem: expect.stringMatching(/damaged|too early/) })
    await pack('biblionox-20200101-000002.tar.gz', [{ name: '../../escaped.txt', from: Buffer.from('x') }])
    expect((await checkBackup('biblionox-20200101-000002.tar.gz', db)).problem).toMatch(/doesn't belong/)
    expect(existsSync(path.join(dir, '..', 'escaped.txt'))).toBe(false)
    await pack('biblionox-20200101-000003.tar.gz', [{ name: 'biblionox.db', from: Buffer.alloc(9000, 65) }])
    expect((await checkBackup('biblionox-20200101-000003.tar.gz', db)).problem).toMatch(/database in it is damaged/)
    await db.query("INSERT INTO schema_migrations (name) VALUES ('9999-from-the-future')")
    const { name } = await makeBackup(db)
    await db.query("DELETE FROM schema_migrations WHERE name = '9999-from-the-future'")
    expect((await checkBackup(name, db)).problem).toMatch(/newer version/)
    expect(readdirSync(process.env.BACKUP_DIR!).filter((n) => n.startsWith('.'))).toEqual([])
  })

  it('is for admins, and every step goes into the activity log', async () => {
    for (const [method, url] of [['get', '/admin/backups'], ['post', '/admin/backups'], ['put', '/admin/backups/settings'], ['delete', '/admin/backups/x']] as const) {
      await request(app)[method](`/api/v2${url}`).set(reader.auth).expect(403)
      await request(app)[method](`/api/v2${url}`).expect(401)
    }
    await ActivityEvent.destroy({ where: {} })
    await Setting.destroy({ where: { key: 'backup' } })
    const { body } = await request(app).post('/api/v2/admin/backups').set(admin.auth).expect(202)
    await queue.drain()
    const job = (await Job.findByPk(body.jobId))!
    expect(job.get('status')).toBe('done')
    const name = (job.get('state') as { name: string }).name
    const list = await request(app).get('/api/v2/admin/backups').set(admin.auth).expect(200)
    expect(list.body).toMatchObject({ database: db.getDialect(), settings: { schedule: 'off', keep: 7 } })
    expect(list.body.backups.map((b: { name: string }) => b.name)).toContain(name)

    await request(app).post(`/api/v2/admin/backups/${name}/link`).set(reader.auth).expect(403)
    const { url } = (await request(app).post(`/api/v2/admin/backups/${name}/link`).set(admin.auth).expect(200)).body
    const got = await request(app).get(url).buffer().parse((res, done) => {
      const all: Buffer[] = []
      res.on('data', (c: Buffer) => all.push(c)).on('end', () => done(null, Buffer.concat(all)))
    })
    expect(got.status).toBe(200)
    expect(got.headers['content-disposition']).toContain(name)
    expect(got.body.equals(readFileSync(backupPath(name)))).toBe(true)
    await request(app).get(url).expect(404)

    // An admin who stopped being one can't use a link made before.
    const late = (await request(app).post(`/api/v2/admin/backups/${name}/link`).set(admin.auth).expect(200)).body.url
    await User.update({ role: 'user' }, { where: { id: admin.id } })
    await request(app).get(late).expect(404)
    await User.update({ role: 'admin' }, { where: { id: admin.id } })

    for (const wrong of ['..%2F..%2Fsecret', 'my-notes.txt', '..%5Cx.tar.gz']) await request(app).delete(`/api/v2/admin/backups/${wrong}`).set(admin.auth).expect(404)
    await request(app).delete(`/api/v2/admin/backups/${name}`).set(admin.auth).expect(204)
    expect(existsSync(path.join(process.env.BACKUP_DIR!, name))).toBe(false)
    await new Promise((r) => setTimeout(r, 50))
    const log = (await ActivityEvent.findAll()).map((e) => e.get('action') as string)
    expect(log.filter((a) => a.startsWith('POST /admin/backups'))).toHaveLength(3)
    expect(log.some((a) => a.startsWith('DELETE /admin/backups'))).toBe(true)
  })

  it('makes one from a database file while the library is in use', async () => {
    const storage = path.join(dir, 'own', 'biblionox.db')
    mkdirSync(path.dirname(storage))
    const own = createSequelize({ dialect: 'sqlite', storage })
    await own.query('CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT)')
    await own.query("INSERT INTO notes (text) VALUES ('hello')")
    expect((await makeBackup(own)).size).toBeGreaterThan(0)
    await own.close()
  })
})

it('reads settings that were never saved, or broken, as the defaults', async () => {
  await Setting.upsert({ key: 'backup', value: '{broken' })
  expect(await backupSettings()).toEqual({ schedule: 'off', hour: 3, keep: 7 })
})
