import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, promises as fs, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Op, type Sequelize } from 'sequelize'
import { testConnection } from '../acquisition/connections.js'
import { tool } from '../acquisition/media.js'
import { migrator } from '../db/migrate.js'
import { uploadedCoversDir } from '../library/covers.js'
import { ClientConnection, IndexerConnection, Job, Library } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { inboxFolder } from './inbox.js'
import { inLanguage, jobName, say, type Text } from '../i18n/index.js'
import { internetChecks } from './internet-checks.js'

export type DoctorStatus = 'ok' | 'warn' | 'fail' | 'info'
export type DoctorGroup = 'server' | 'database' | 'folders' | 'tools' | 'connections' | 'jobs' | 'internet'

export interface DoctorCheck {
  group: DoctorGroup
  name: string
  status: DoctorStatus
  detail: string
  /** What to do about it, when there's something to do. */
  fix?: string
}
/** A check before it is put into the reader's language. */
export type Check = Omit<DoctorCheck, 'name' | 'detail' | 'fix'> & { name: Text; detail: Text; fix?: Text }

/** Below this much free space (or 5% of the disk) a folder is flagged. */
const LOW_SPACE = 2 * 1024 ** 3

function size(bytes: number) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let n = bytes
  let i = 0
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024
    i++
  }
  return `${n.toFixed(n < 10 && i ? 1 : 0)} ${units[i]}`
}

async function freeSpace(folder: string): Promise<{ free: number; total: number } | null> {
  try {
    const s = await fs.statfs(folder)
    return { free: s.bavail * s.bsize, total: s.blocks * s.bsize }
  } catch {
    return null
  }
}

/** Writes and removes a small file: the only sure test on network shares, where access() can say yes and a write still fails. */
async function canWrite(folder: string): Promise<boolean> {
  const probe = path.join(folder, `.biblionox-check-${randomBytes(4).toString('hex')}`)
  try {
    await fs.writeFile(probe, '')
    await fs.rm(probe, { force: true })
    return true
  } catch {
    return false
  }
}

async function folderCheck(group: DoctorGroup, name: Text, folder: string, opts: { needWrite: boolean; whyWrite: Text; create?: boolean }): Promise<Check> {
  if (opts.create) await fs.mkdir(folder, { recursive: true }).catch(() => undefined)
  let isDir = false
  try {
    isDir = statSync(folder).isDirectory()
  } catch {
    // missing
  }
  if (!isDir) return { group, name, status: 'fail', detail: say("{folder} can't be found", { folder }), fix: say('Check the folder exists and is mounted into the container.') }
  try {
    await fs.readdir(folder)
  } catch {
    return { group, name, status: 'fail', detail: say("{folder} can't be read", { folder }), fix: say('Give the user the server runs as read access to this folder.') }
  }
  const writable = await canWrite(folder)
  const space = await freeSpace(folder)
  const room = space ? { folder, free: size(space.free), total: size(space.total) } : null
  if (!writable) {
    return {
      group,
      name,
      status: opts.needWrite ? 'fail' : 'warn',
      detail: room ? say('{folder} is read-only, {free} free of {total}', room) : say('{folder} is read-only', { folder }),
      fix: say("{why} Mount the folder read-write, or give the server's user write access.", { why: opts.whyWrite })
    }
  }
  if (space && (space.free < LOW_SPACE || space.free < space.total * 0.05)) {
    return { group, name, status: 'warn', detail: say('{folder}: only {free} free of {total}', room!), fix: say('Free some space on this disk.') }
  }
  return { group, name, status: 'ok', detail: room ? say('{folder}, {free} free of {total}', room) : folder }
}

function command(cmd: string, args = ['--version']): string | null {
  try {
    const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 10_000 })
    if (r.status !== 0) return null
    return (r.stdout || r.stderr).trim().split('\n')[0] ?? ''
  } catch {
    return null
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([p, new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms).unref())])
}

async function serverChecks(): Promise<Check[]> {
  const checks: Check[] = []
  const major = Number(process.versions.node.split('.')[0])
  checks.push({ group: 'server', name: 'Node.js', status: major >= 20 ? 'ok' : 'fail', detail: say('Version {version}', { version: process.versions.node }), fix: major >= 20 ? undefined : say('Run the server on Node.js 20 or newer.') })
  checks.push({
    group: 'server',
    name: say('Public address'),
    status: process.env.PUBLIC_URL ? 'ok' : 'info',
    detail: process.env.PUBLIC_URL ? process.env.PUBLIC_URL : say('Not set. Links in OPDS, podcast feeds and notifications use the address each request came in on.'),
    fix: process.env.PUBLIC_URL ? undefined : say('Set PUBLIC_URL if people reach the server through a proxy or a different name.')
  })
  checks.push({ group: 'server', name: say('Time zone'), status: 'info', detail: say('{zone}, server time {time}', { zone: Intl.DateTimeFormat().resolvedOptions().timeZone, time: new Date().toISOString() }) })
  const mem = process.memoryUsage().rss
  checks.push({ group: 'server', name: say('Memory'), status: 'info', detail: say('Server uses {used}; {free} free of {total}', { used: size(mem), free: size(os.freemem()), total: size(os.totalmem()) }) })
  return checks
}

async function databaseChecks(sequelize: Sequelize): Promise<Check[]> {
  const dialect = sequelize.getDialect()
  const checks: Check[] = []
  try {
    const started = Date.now()
    await sequelize.query('SELECT 1')
    const ms = Date.now() - started
    checks.push({ group: 'database', name: say('Connection'), status: ms > 500 ? 'warn' : 'ok', detail: say('{database}, answered in {ms} ms', { database: dialect, ms }), fix: ms > 500 ? say('The database is slow to answer. Check the database server and the network to it.') : undefined })
  } catch (err) {
    checks.push({ group: 'database', name: say('Connection'), status: 'fail', detail: err instanceof Error ? err.message : String(err), fix: say('Check the DB_ settings and that the database server is running.') })
    return checks
  }
  const pending = await migrator(sequelize)
    .pending()
    .catch(() => null)
  if (pending) {
    checks.push(
      pending.length
        ? { group: 'database', name: say('Schema'), status: 'fail', detail: say('Updates not applied: {count}', { count: pending.length }), fix: say('Restart the server; it applies them on start.') }
        : { group: 'database', name: say('Schema'), status: 'ok', detail: say('Up to date') }
    )
  }
  const storage = process.env.DB_STORAGE
  if (dialect === 'sqlite' && storage && storage !== ':memory:') {
    checks.push(await folderCheck('database', say('Database folder'), path.dirname(path.resolve(storage)), { needWrite: true, whyWrite: say('The database is saved here.') }))
  }
  return checks
}

async function folderChecks(): Promise<Check[]> {
  const checks: Promise<Check>[] = []
  const libraries = await Library.findAll({ order: [['name', 'ASC']] })
  for (const lib of libraries) {
    for (const folder of (lib.get('folders') as string[]) ?? []) {
      checks.push(
        folderCheck('folders', lib.get('name') as string, folder, {
          needWrite: false,
          whyWrite: say('Removing copies, renaming files, writing metadata and saving downloads need write access.')
        })
      )
    }
  }
  const inbox = await inboxFolder()
  if (inbox) checks.push(folderCheck('folders', say('Inbox'), inbox, { needWrite: true, whyWrite: say('Files are moved out of the inbox once they are filed.') }))
  checks.push(folderCheck('folders', say('Uploaded covers'), uploadedCoversDir(), { needWrite: true, whyWrite: say('Covers people upload are saved here.'), create: true }))
  const cache = process.env.CACHE_DIR ?? path.join(os.tmpdir(), 'biblionox-cache')
  checks.push(folderCheck('folders', say('Cache'), cache, { needWrite: true, whyWrite: say('Converted books, comic pages and downloads in progress are kept here.'), create: true }))
  const plugins = process.env.PLUGINS_DIR
  if (plugins && existsSync(plugins)) checks.push(folderCheck('folders', say('Plugins'), plugins, { needWrite: false, whyWrite: say('Only needed to install plugins from the app.') }))
  return Promise.all(checks)
}

async function toolChecks(): Promise<Check[]> {
  const checks: Check[] = []
  for (const name of ['ffmpeg', 'ffprobe'] as const) {
    const found = tool(name)
    const version = found ? command(found, ['-version']) : null
    checks.push(
      found
        ? { group: 'tools', name, status: 'ok', detail: version?.replace(/ Copyright.*$/, '') ?? found }
        : {
            group: 'tools',
            name,
            status: 'warn',
            detail: say('Not found'),
            fix: say('Audiobook lengths, chapters, splitting, joining and conversions need {tool}. The Docker image includes it; elsewhere install it or set {setting}.', { tool: name, setting: `${name.toUpperCase()}_PATH` })
          }
    )
  }
  const ocr = command('ocrmypdf')
  checks.push(ocr ? { group: 'tools', name: 'OCRmyPDF', status: 'ok', detail: say('Version {version}', { version: ocr }) } : { group: 'tools', name: 'OCRmyPDF', status: 'info', detail: say('Not found. Making scanned PDFs searchable is off.'), fix: say('Install ocrmypdf to turn it on.') })
  const convert = process.env.EBOOK_CONVERT_PATH
  if (convert) {
    const ok = command(convert)
    checks.push(ok ? { group: 'tools', name: say('Ebook converter'), status: 'ok', detail: ok } : { group: 'tools', name: say('Ebook converter'), status: 'fail', detail: say("{command} didn't run", { command: convert }), fix: say('Check EBOOK_CONVERT_PATH.') })
  }
  try {
    const { libarchiveWasm } = await import('libarchive-wasm')
    await libarchiveWasm()
    checks.push({ group: 'tools', name: say('Comic archives'), status: 'ok', detail: say('CBZ, CBR, CB7 and CBT can be opened') })
  } catch (err) {
    checks.push({ group: 'tools', name: say('Comic archives'), status: 'warn', detail: say("CBR, CB7 and CBT can't be opened: {error}", { error: err instanceof Error ? err.message : String(err) }), fix: say('Reinstall the server; the archive library is missing.') })
  }
  return checks
}

const NO_ANSWER = 'No answer within 20 seconds'

async function connectionChecks(host: PluginHost | undefined): Promise<Check[]> {
  const [indexers, clients] = await Promise.all([IndexerConnection.findAll({ where: { enabled: true } }), ClientConnection.findAll({ where: { enabled: true } })])
  if (!indexers.length && !clients.length) return [{ group: 'connections', name: say('Download clients and indexers'), status: 'info', detail: say('None set up') }]
  if (!host) return [{ group: 'connections', name: say('Download clients and indexers'), status: 'warn', detail: say("Plugins aren't running, so connections can't be tested") }]
  const all = [...clients.map((c) => ['client', c] as const), ...indexers.map((c) => ['indexer', c] as const)]
  return Promise.all(
    all.map(async ([kind, c]) => {
      const result = await withTimeout(testConnection(host, kind, c), 20_000, { ok: false, message: NO_ANSWER })
      const name = say(kind === 'client' ? 'Download client: {name}' : 'Indexer: {name}', { name: c.get('name') as string })
      return result.ok
        ? { group: 'connections' as const, name, status: 'ok' as const, detail: result.message ?? say('Connected') }
        : { group: 'connections' as const, name, status: 'fail' as const, detail: result.message === NO_ANSWER ? say(NO_ANSWER) : (result.message ?? say('Test failed')), fix: say('Check its address and sign-in under Acquisition.') }
    })
  )
}

async function jobChecks(): Promise<Check[]> {
  const day = new Date(Date.now() - 24 * 3600_000)
  const hour = new Date(Date.now() - 3600_000)
  const [failed, stuck, waiting] = await Promise.all([
    Job.count({ where: { status: 'failed', updatedAt: { [Op.gte]: day } } }),
    Job.count({ where: { status: 'running', lockedAt: { [Op.lt]: hour } } }),
    Job.count({ where: { status: 'queued', runAfter: { [Op.lte]: new Date() } } })
  ])
  const last = failed ? await Job.findOne({ where: { status: 'failed', updatedAt: { [Op.gte]: day } }, order: [['updatedAt', 'DESC']] }) : null
  return [
    failed
      ? { group: 'jobs', name: say('Failed jobs'), status: 'warn', detail: say('{count} in the last day. Latest: {job}: {error}', { count: failed, job: jobName((last?.get('type') as string) ?? ''), error: ((last?.get('error') as string) ?? '').split('\n')[0] }), fix: say('See Jobs for details and retry.') }
      : { group: 'jobs', name: say('Failed jobs'), status: 'ok', detail: say('None in the last day') },
    stuck
      ? { group: 'jobs', name: say('Long-running jobs'), status: 'warn', detail: say('{count} running for more than an hour', { count: stuck }), fix: say('Big scans and conversions can take that long. If nothing moves, restart the server.') }
      : { group: 'jobs', name: say('Long-running jobs'), status: 'ok', detail: say('None') },
    { group: 'jobs', name: say('Waiting jobs'), status: waiting > 100 ? 'warn' : 'info', detail: say('{count} waiting to run', { count: waiting }), fix: waiting > 100 ? say('Raise JOB_CONCURRENCY if the server has spare CPU.') : undefined }
  ]
}

/** Everything the server needs from its surroundings, checked in one go for the Doctor page, in the reader's language. */
export async function runDoctor(sequelize: Sequelize, host?: PluginHost, locale?: string): Promise<DoctorCheck[]> {
  // First, on its own: looking for the tools holds everything up, which would count as a slow database.
  const database = await databaseChecks(sequelize)
  const parts = await Promise.all([serverChecks(), database, folderChecks(), toolChecks(), connectionChecks(host), jobChecks(), internetChecks(sequelize)])
  return parts.flat().map(({ fix, ...c }) => ({ ...c, name: inLanguage(c.name, locale), detail: inLanguage(c.detail, locale), ...(fix ? { fix: inLanguage(fix, locale) } : {}) }))
}
