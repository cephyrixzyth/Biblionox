import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { mkdir, open, readdir, rename, rm, stat, statfs } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { createGunzip, createGzip } from 'node:zlib'
import { QueryTypes, type Sequelize } from 'sequelize'
import { record } from '../activity/log.js'
import { createSequelize } from '../db/index.js'
import { migrator } from '../db/migrate.js'
import type { JobQueue } from '../jobs/queue.js'
import { inTurn } from '../jobs/turns.js'
import { uploadedCoversDir } from '../library/covers.js'
import { mediaDir } from '../library/work-media.js'
import { Setting } from '../model/index.js'
import { readTar, writeTar, type TarSource } from './tar.js'

/**
 * Backups made by the server itself. Each is one .tar.gz with a clean copy of the database, which
 * holds everything people did and every setting made in the app, and the covers, recordings and pictures
 * they uploaded.
 * The copy is a SQLite file whatever database the server uses, so that every backup can be checked,
 * and put back into any of them, without that database's own tools.
 */

export const BACKUP_JOB = 'backup.run'
export const BACKUP_CHECK_JOB = 'backup.check'
const SETTING = 'backup'
const DATABASE = 'biblionox.db'
const NAME = /^biblionox-\d{8}-\d{6}(?:-\d{1,3})?\.tar\.gz$/
/** The only things a backup holds. Anything else in one was put there by someone else. */
const ENTRY = /^(?:biblionox\.db|backup\.json|(?:covers|media)\/[\w-][\w.-]*)$/
const HOUR = 3600_000

const bad = (message: string) => Object.assign(new Error(message), { name: 'BadInput' })
const notFound = () => Object.assign(new Error('That backup is not there'), { name: 'NotFound' })

export const BACKUP_SCHEDULES = ['off', 'daily', 'weekly'] as const
export interface BackupSettings {
  schedule: (typeof BACKUP_SCHEDULES)[number]
  /** The hour of the day it runs at, in the server's time zone. Weekly ones run on Sundays. */
  hour: number
  /** How many backups stay; older ones are deleted after a new one was made. */
  keep: number
}
const DEFAULTS: BackupSettings = { schedule: 'off', hour: 3, keep: 7 }
/** As last read or saved; the queue asks for the next run's time without waiting. */
let current: BackupSettings = { ...DEFAULTS }

export async function backupSettings(): Promise<BackupSettings> {
  const row = await Setting.findByPk(SETTING)
  let stored: Partial<BackupSettings> = {}
  try {
    stored = JSON.parse((row?.get('value') as string) || '{}') as Partial<BackupSettings>
  } catch {
    // Unreadable: as if never set.
  }
  current = { ...DEFAULTS, ...stored }
  return current
}

export async function saveBackupSettings(input: unknown, queue?: JobQueue): Promise<BackupSettings> {
  const body = (input ?? {}) as Record<string, unknown>
  const next = { ...(await backupSettings()) }
  if (body.schedule !== undefined) {
    if (!BACKUP_SCHEDULES.includes(body.schedule as BackupSettings['schedule'])) throw bad(`Choose one of ${BACKUP_SCHEDULES.join(', ')}`)
    next.schedule = body.schedule as BackupSettings['schedule']
  }
  const whole = (key: 'hour' | 'keep', min: number, max: number) => {
    if (body[key] === undefined) return
    const n = Number(body[key])
    if (body[key] === '' || !Number.isInteger(n) || n < min || n > max) throw bad(`${key} must be a whole number from ${min} to ${max}`)
    next[key] = n
  }
  whole('hour', 0, 23)
  whole('keep', 1, 100)
  await Setting.upsert({ key: SETTING, value: JSON.stringify(next) })
  current = next
  if (queue) await scheduleBackups(queue, true)
  return next
}

/** The next time the schedule comes round, or null when it is off. */
export function nextBackupAt(s: BackupSettings = current, now = new Date()): Date | null {
  if (s.schedule === 'off') return null
  const at = new Date(now)
  at.setHours(s.hour, 0, 0, 0)
  while (at <= now || (s.schedule === 'weekly' && at.getDay() !== 0)) at.setDate(at.getDate() + 1)
  return at
}

/** Backups go beside the database (in Docker, /data/backups). BACKUP_DIR puts them somewhere better, like another disk. */
export function backupDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.BACKUP_DIR?.trim()) return path.resolve(env.BACKUP_DIR.trim())
  if (env.DB_STORAGE && env.DB_STORAGE !== ':memory:') return path.join(path.dirname(path.resolve(env.DB_STORAGE)), 'backups')
  return path.resolve('data', 'backups')
}

/** Where a backup is, from its name. Only names this server gives are looked for, so no other file can be reached. */
export function backupPath(name: string): string {
  if (!NAME.test(name)) throw notFound()
  return path.join(backupDir(), name)
}

export interface BackupFile {
  name: string
  size: number
  at: Date
}

/** The backups there are, newest first. */
export async function listBackups(): Promise<BackupFile[]> {
  const names = await readdir(backupDir()).catch(() => [] as string[])
  const out: BackupFile[] = []
  for (const name of names.filter((n) => NAME.test(n))) {
    const st = await stat(path.join(backupDir(), name)).catch(() => null)
    if (st?.isFile()) out.push({ name, size: st.size, at: st.mtime })
  }
  // The name holds when it was made, which copying the file elsewhere and back doesn't change.
  return out.sort((a, b) => (a.name < b.name ? 1 : -1))
}

export async function deleteBackup(name: string) {
  const file = backupPath(name)
  if (!(await stat(file).catch(() => null))) throw notFound()
  await rm(file)
}

const storageOf = (db: Sequelize) => {
  const storage = (db as unknown as { options: { storage?: string } }).options.storage
  return storage && storage !== ':memory:' ? storage : null
}

/**
 * Copies a database server's contents into a new SQLite file. It has a process of its own: the
 * models can only belong to one database at a time, and the server stays quick meanwhile.
 */
async function copyToFile(file: string) {
  // The second place is for running from the source files, as the tests do.
  const script = ['../cli/backup-database.js', '../../dist/cli/backup-database.js'].map((p) => fileURLToPath(new URL(p, import.meta.url))).find((p) => existsSync(p))
  if (!script) throw new Error('The program that copies the database is missing')
  const child = spawn(process.execPath, [script, file], { stdio: ['ignore', 'ignore', 'pipe'] })
  let said = ''
  child.stderr.on('data', (c: Buffer) => (said = (said + c.toString('utf8')).slice(-2000)))
  const code = await new Promise<number | null>((resolve, reject) => child.on('error', reject).on('close', resolve))
  if (code !== 0) throw new Error(`The database could not be copied: ${said.trim().split('\n').at(-1) || `the copy stopped (${code ?? 'killed'})`}`)
}

/** Leftovers of a backup or check the server was stopped in the middle of. */
async function tidyLeftovers(dir: string) {
  for (const n of await readdir(dir)) if (/^\.(making|check)-/.test(n)) await rm(path.join(dir, n), { force: true }).catch(() => undefined)
}

async function newName(dir: string, now: Date) {
  const two = (n: number) => String(n).padStart(2, '0')
  const base = `biblionox-${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`
  const taken = new Set(await readdir(dir))
  for (let n = 1; ; n++) {
    const name = `${base}${n > 1 ? `-${n}` : ''}.tar.gz`
    if (!taken.has(name)) return name
  }
}

/** Makes a backup and returns its file name. Older ones past the number to keep are deleted once it is whole. */
export function makeBackup(db: Sequelize, now = new Date()): Promise<{ name: string; size: number; covers: number }> {
  return inTurn('backup', async () => {
    const dir = backupDir()
    await mkdir(dir, { recursive: true })
    await tidyLeftovers(dir)
    const builtIn = db.getDialect() === 'sqlite'
    const storage = builtIn ? storageOf(db) : null
    if (storage) {
      const [{ size }, space] = [await stat(storage), await statfs(dir).catch(() => null)]
      // The copy and the packed file are both there for a moment.
      if (space && space.bavail * space.bsize < size * 2) throw bad(`There is not enough free space in ${dir} for a backup`)
    }
    const copy = path.join(dir, `.making-${randomBytes(6).toString('hex')}.db`)
    const making = `${copy}.tar.gz`
    try {
      if (builtIn) {
        // A connection of its own: on the shared one, every other query would wait until the copy is done.
        const own = storage ? createSequelize({ dialect: 'sqlite', storage }) : db
        try {
          await own.query('VACUUM INTO :copy', { replacements: { copy } })
        } finally {
          if (own !== db) await own.close()
        }
      } else await copyToFile(copy)
      const coversFrom = uploadedCoversDir()
      const covers = (await readdir(coversFrom, { withFileTypes: true }).catch(() => [])).filter((f) => f.isFile() && ENTRY.test(`covers/${f.name}`)).map((f) => f.name)
      const mediaFrom = mediaDir()
      // Names starting with a dot are still coming in.
      const media = (await readdir(mediaFrom, { withFileTypes: true }).catch(() => [])).filter((f) => f.isFile() && ENTRY.test(`media/${f.name}`)).map((f) => f.name)
      const about = { app: 'Biblionox', madeAt: now.toISOString(), covers: covers.length, media: media.length }
      const sources: TarSource[] = [
        { name: 'backup.json', from: Buffer.from(JSON.stringify(about, null, 2)) },
        { name: DATABASE, from: copy },
        ...covers.map((c) => ({ name: `covers/${c}`, from: path.join(coversFrom, c) })),
        ...media.map((m) => ({ name: `media/${m}`, from: path.join(mediaFrom, m) }))
      ]
      await pipeline(Readable.from(writeTar(sources)), createGzip(), createWriteStream(making, { mode: 0o600 }))
      const name = await newName(dir, now)
      await rename(making, path.join(dir, name))
      const { keep } = await backupSettings()
      for (const old of (await listBackups()).filter((b) => b.name !== name).slice(keep - 1)) await rm(path.join(dir, old.name), { force: true })
      return { name, size: (await stat(path.join(dir, name))).size, covers: covers.length }
    } finally {
      for (const f of [copy, `${copy}-journal`, making]) await rm(f, { force: true }).catch(() => undefined)
    }
  })
}

export interface BackupCheck {
  ok: boolean
  /** What is wrong with it, in words an admin can act on. */
  problem: string | null
  accounts: number
  books: number
  covers: number
  madeAt: string | null
}

/**
 * Whether a backup can be used: the archive is whole, the database in it opens and is sound, and it
 * isn't from a newer version than this one. Works on a scratch copy that is deleted again; the
 * library in use is not touched.
 */
export function checkBackup(name: string, db: Sequelize): Promise<BackupCheck> {
  const file = backupPath(name)
  return inTurn('backup', async () => {
    if (!(await stat(file).catch(() => null))) throw notFound()
    const out: BackupCheck = { ok: false, problem: null, accounts: 0, books: 0, covers: 0, madeAt: null }
    const scratch = path.join(backupDir(), `.check-${randomBytes(6).toString('hex')}.db`)
    let copy: Awaited<ReturnType<typeof open>> | null = null
    let opened: Sequelize | null = null
    try {
      let found = false
      let about = ''
      const input = createReadStream(file)
      const unpacked = createGunzip()
      // A read error must end the reading below, not the server.
      input.on('error', (err) => unpacked.destroy(err))
      await readTar(input.pipe(unpacked), async (entry) => {
        if (!entry.file || !ENTRY.test(entry.name)) throw new Error(`It holds something that doesn't belong in a backup (${entry.name.slice(0, 80)})`)
        if (entry.name === DATABASE) {
          if (found) throw new Error('It holds two databases')
          found = true
          copy = await open(scratch, 'wx', 0o600)
          return async (chunk) => {
            // write() may take less than it was given.
            for (let at = 0; at < chunk.length; ) at += (await copy!.write(chunk, at)).bytesWritten
          }
        }
        if (entry.name.startsWith('covers/')) out.covers++
        if (entry.name === 'backup.json' && entry.size < 10_000) return (chunk) => void (about += chunk.toString('utf8'))
        return null
      })
      await (copy as Awaited<ReturnType<typeof open>> | null)?.close()
      copy = null
      if (!found) throw new Error('There is no database in it')
      out.madeAt = (JSON.parse(about || '{}') as { madeAt?: string }).madeAt ?? null
      opened = createSequelize({ dialect: 'sqlite', storage: scratch })
      const rows = async <T>(sql: string) => (await opened!.query(sql, { type: QueryTypes.SELECT })) as T[]
      const sound = await rows<{ quick_check: string }>('PRAGMA quick_check(1)')
      if (sound[0]?.quick_check !== 'ok') throw new Error('The database in it is damaged')
      const known = new Set((await migrator(db).executed()).map((m) => m.name))
      const newer = (await rows<{ name: string }>('SELECT name FROM schema_migrations')).filter((m) => !known.has(m.name))
      if (newer.length) throw new Error('It was made by a newer version of Biblionox. Update the server before restoring it')
      out.accounts = (await rows<{ n: number }>('SELECT COUNT(*) AS n FROM users'))[0].n
      out.books = (await rows<{ n: number }>('SELECT COUNT(*) AS n FROM works'))[0].n
      out.ok = true
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const code = (err as NodeJS.ErrnoException)?.code ?? ''
      out.problem = code.startsWith('Z_') ? 'The archive is damaged' : /SQLITE|no such table|not a database|malformed/i.test(message) ? 'The database in it is damaged' : message
    } finally {
      await (copy as Awaited<ReturnType<typeof open>> | null)?.close().catch(() => undefined)
      await opened?.close().catch(() => undefined)
      for (const f of [scratch, `${scratch}-journal`]) await rm(f, { force: true }).catch(() => undefined)
    }
    return out
  })
}

// A backup is opened by the browser itself, which can't send the sign-in with it. So the app asks
// for an address that works once, for a minute.
const LINK_MS = 60_000
const links = new Map<string, { name: string; userId: string; until: number }>()
const linkKey = (code: string) => createHash('sha256').update(code).digest('hex')

export async function downloadCode(name: string, userId: string): Promise<string> {
  if (!(await stat(backupPath(name)).catch(() => null))) throw notFound()
  for (const [key, l] of links) if (l.until < Date.now()) links.delete(key)
  const code = randomBytes(32).toString('base64url')
  links.set(linkKey(code), { name, userId, until: Date.now() + LINK_MS })
  return code
}

export function takeDownload(code: string): { name: string; userId: string } | null {
  const link = links.get(linkKey(code))
  links.delete(linkKey(code))
  return link && link.until >= Date.now() ? link : null
}

export function defineBackupJobs(queue: JobQueue, db: Sequelize) {
  queue.every(BACKUP_JOB, () => {
    const next = nextBackupAt()
    return next ? Math.max(1000, next.getTime() - Date.now()) : 0
  })
  queue.define<{ by?: string }, { name?: string; check?: BackupCheck }>(BACKUP_JOB, {
    maxAttempts: 2,
    stages: [
      {
        name: 'copy',
        async run(ctx) {
          ctx.state.name = (await makeBackup(db)).name
          if (!ctx.payload.by) await record('Scheduled backup', { summary: ctx.state.name })
        }
      },
      {
        name: 'check',
        async run(ctx) {
          // A backup nobody can open is worse than none, as it looks like one.
          ctx.state.check = await checkBackup(ctx.state.name!, db)
          if (!ctx.state.check.ok) throw new Error(`The backup ${ctx.state.name} can't be used: ${ctx.state.check.problem}`)
        }
      }
    ]
  })
  queue.define<{ name: string }, { check?: BackupCheck }>(BACKUP_CHECK_JOB, {
    maxAttempts: 1,
    stages: [
      {
        name: 'check',
        async run(ctx) {
          ctx.state.check = await checkBackup(ctx.payload.name, db)
        }
      }
    ]
  })
}

/** Lines up the next scheduled backup. One that came due while the server was off runs soon after it starts. */
export async function scheduleBackups(queue: JobQueue, changed = false) {
  const next = nextBackupAt(await backupSettings())
  if (changed || !next) await queue.unschedule(BACKUP_JOB)
  if (next) await queue.schedule(BACKUP_JOB, Math.max(HOUR / 60, next.getTime() - Date.now()))
}
