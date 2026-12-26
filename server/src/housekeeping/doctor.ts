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

async function folderCheck(group: DoctorGroup, name: string, folder: string, opts: { needWrite: boolean; whyWrite: string; create?: boolean }): Promise<DoctorCheck> {
  if (opts.create) await fs.mkdir(folder, { recursive: true }).catch(() => undefined)
  let isDir = false
  try {
    isDir = statSync(folder).isDirectory()
  } catch {
    // missing
  }
  if (!isDir) return { group, name, status: 'fail', detail: `${folder} can't be found`, fix: 'Check the folder exists and is mounted into the container.' }
  try {
    await fs.readdir(folder)
  } catch {
    return { group, name, status: 'fail', detail: `${folder} can't be read`, fix: 'Give the user the server runs as read access to this folder.' }
  }
  const writable = await canWrite(folder)
  const space = await freeSpace(folder)
  const spaceText = space ? `, ${size(space.free)} free of ${size(space.total)}` : ''
  if (!writable) {
    return {
      group,
      name,
      status: opts.needWrite ? 'fail' : 'warn',
      detail: `${folder} is read-only${spaceText}`,
      fix: `${opts.whyWrite} Mount the folder read-write, or give the server's user write access.`
    }
  }
  if (space && (space.free < LOW_SPACE || space.free < space.total * 0.05)) {
    return { group, name, status: 'warn', detail: `${folder}: only ${size(space.free)} free of ${size(space.total)}`, fix: 'Free some space on this disk.' }
  }
  return { group, name, status: 'ok', detail: `${folder}${spaceText}` }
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

async function serverChecks(): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = []
  const major = Number(process.versions.node.split('.')[0])
  checks.push({ group: 'server', name: 'Node.js', status: major >= 20 ? 'ok' : 'fail', detail: `Version ${process.versions.node}`, fix: major >= 20 ? undefined : 'Run the server on Node.js 20 or newer.' })
  checks.push({
    group: 'server',
    name: 'Public address',
    status: process.env.PUBLIC_URL ? 'ok' : 'info',
    detail: process.env.PUBLIC_URL ? process.env.PUBLIC_URL : 'Not set. Links in OPDS, podcast feeds and notifications use the address each request came in on.',
    fix: process.env.PUBLIC_URL ? undefined : 'Set PUBLIC_URL if people reach the server through a proxy or a different name.'
  })
  checks.push({ group: 'server', name: 'Time zone', status: 'info', detail: `${Intl.DateTimeFormat().resolvedOptions().timeZone}, server time ${new Date().toISOString()}` })
  const mem = process.memoryUsage().rss
  checks.push({ group: 'server', name: 'Memory', status: 'info', detail: `Server uses ${size(mem)}; ${size(os.freemem())} free of ${size(os.totalmem())}` })
  return checks
}

async function databaseChecks(sequelize: Sequelize): Promise<DoctorCheck[]> {
  const dialect = sequelize.getDialect()
  const checks: DoctorCheck[] = []
  try {
    const started = Date.now()
    await sequelize.query('SELECT 1')
    const ms = Date.now() - started
    checks.push({ group: 'database', name: 'Connection', status: ms > 500 ? 'warn' : 'ok', detail: `${dialect}, answered in ${ms} ms`, fix: ms > 500 ? 'The database is slow to answer. Check the database server and the network to it.' : undefined })
  } catch (err) {
    checks.push({ group: 'database', name: 'Connection', status: 'fail', detail: err instanceof Error ? err.message : String(err), fix: 'Check the DB_ settings and that the database server is running.' })
    return checks
  }
  const pending = await migrator(sequelize)
    .pending()
    .catch(() => null)
  if (pending) {
    checks.push(
      pending.length
        ? { group: 'database', name: 'Schema', status: 'fail', detail: `${pending.length} update(s) not applied`, fix: 'Restart the server; it applies them on start.' }
        : { group: 'database', name: 'Schema', status: 'ok', detail: 'Up to date' }
    )
  }
  const storage = process.env.DB_STORAGE
  if (dialect === 'sqlite' && storage && storage !== ':memory:') {
    checks.push(await folderCheck('database', 'Database folder', path.dirname(path.resolve(storage)), { needWrite: true, whyWrite: 'The database is saved here.' }))
  }
  return checks
}

async function folderChecks(): Promise<DoctorCheck[]> {
  const checks: Promise<DoctorCheck>[] = []
  const libraries = await Library.findAll({ order: [['name', 'ASC']] })
  for (const lib of libraries) {
    for (const folder of (lib.get('folders') as string[]) ?? []) {
      checks.push(
        folderCheck('folders', `${lib.get('name') as string}`, folder, {
          needWrite: false,
          whyWrite: 'Removing copies, renaming files, writing metadata and saving downloads need write access.'
        })
      )
    }
  }
  const inbox = await inboxFolder()
  if (inbox) checks.push(folderCheck('folders', 'Inbox', inbox, { needWrite: true, whyWrite: 'Files are moved out of the inbox once they are filed.' }))
  checks.push(folderCheck('folders', 'Uploaded covers', uploadedCoversDir(), { needWrite: true, whyWrite: 'Covers people upload are saved here.', create: true }))
  const cache = process.env.CACHE_DIR ?? path.join(os.tmpdir(), 'biblionox-cache')
  checks.push(folderCheck('folders', 'Cache', cache, { needWrite: true, whyWrite: 'Converted books, comic pages and downloads in progress are kept here.', create: true }))
  const plugins = process.env.PLUGINS_DIR
  if (plugins && existsSync(plugins)) checks.push(folderCheck('folders', 'Plugins', plugins, { needWrite: false, whyWrite: 'Only needed to install plugins from the app.' }))
  return Promise.all(checks)
}

async function toolChecks(): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = []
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
            detail: 'Not found',
            fix: `Audiobook lengths, chapters, splitting, joining and conversions need ${name}. The Docker image includes it; elsewhere install it or set ${name.toUpperCase()}_PATH.`
          }
    )
  }
  const ocr = command('ocrmypdf')
  checks.push(ocr ? { group: 'tools', name: 'OCRmyPDF', status: 'ok', detail: `Version ${ocr}` } : { group: 'tools', name: 'OCRmyPDF', status: 'info', detail: 'Not found. Making scanned PDFs searchable is off.', fix: 'Install ocrmypdf to turn it on.' })
  const convert = process.env.EBOOK_CONVERT_PATH
  if (convert) {
    const ok = command(convert)
    checks.push(ok ? { group: 'tools', name: 'Ebook converter', status: 'ok', detail: ok } : { group: 'tools', name: 'Ebook converter', status: 'fail', detail: `${convert} didn't run`, fix: 'Check EBOOK_CONVERT_PATH.' })
  }
  try {
    const { libarchiveWasm } = await import('libarchive-wasm')
    await libarchiveWasm()
    checks.push({ group: 'tools', name: 'Comic archives', status: 'ok', detail: 'CBZ, CBR, CB7 and CBT can be opened' })
  } catch (err) {
    checks.push({ group: 'tools', name: 'Comic archives', status: 'warn', detail: `CBR, CB7 and CBT can't be opened: ${err instanceof Error ? err.message : String(err)}`, fix: 'Reinstall the server; the archive library is missing.' })
  }
  return checks
}

async function connectionChecks(host: PluginHost | undefined): Promise<DoctorCheck[]> {
  const [indexers, clients] = await Promise.all([IndexerConnection.findAll({ where: { enabled: true } }), ClientConnection.findAll({ where: { enabled: true } })])
  if (!indexers.length && !clients.length) return [{ group: 'connections', name: 'Download clients and indexers', status: 'info', detail: 'None set up' }]
  if (!host) return [{ group: 'connections', name: 'Download clients and indexers', status: 'warn', detail: "Plugins aren't running, so connections can't be tested" }]
  const all = [...clients.map((c) => ['client', c] as const), ...indexers.map((c) => ['indexer', c] as const)]
  return Promise.all(
    all.map(async ([kind, c]) => {
      const result = await withTimeout(testConnection(host, kind, c), 20_000, { ok: false, message: 'No answer within 20 seconds' })
      const label = kind === 'client' ? 'Download client' : 'Indexer'
      return result.ok
        ? { group: 'connections' as const, name: `${label}: ${c.get('name') as string}`, status: 'ok' as const, detail: result.message ?? 'Connected' }
        : { group: 'connections' as const, name: `${label}: ${c.get('name') as string}`, status: 'fail' as const, detail: result.message ?? 'Test failed', fix: 'Check its address and sign-in under Acquisition.' }
    })
  )
}

async function jobChecks(): Promise<DoctorCheck[]> {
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
      ? { group: 'jobs', name: 'Failed jobs', status: 'warn', detail: `${failed} in the last day. Latest: ${last?.get('type') as string}: ${((last?.get('error') as string) ?? '').split('\n')[0]}`, fix: 'See Jobs for details and retry.' }
      : { group: 'jobs', name: 'Failed jobs', status: 'ok', detail: 'None in the last day' },
    stuck
      ? { group: 'jobs', name: 'Long-running jobs', status: 'warn', detail: `${stuck} running for more than an hour`, fix: 'Big scans and conversions can take that long. If nothing moves, restart the server.' }
      : { group: 'jobs', name: 'Long-running jobs', status: 'ok', detail: 'None' },
    { group: 'jobs', name: 'Waiting jobs', status: waiting > 100 ? 'warn' : 'info', detail: `${waiting} waiting to run`, fix: waiting > 100 ? 'Raise JOB_CONCURRENCY if the server has spare CPU.' : undefined }
  ]
}

/** Everything the server needs from its surroundings, checked in one go for the Doctor page. */
export async function runDoctor(sequelize: Sequelize, host?: PluginHost): Promise<DoctorCheck[]> {
  const parts = await Promise.all([serverChecks(), databaseChecks(sequelize), folderChecks(), toolChecks(), connectionChecks(host), jobChecks(), internetChecks(sequelize)])
  return parts.flat()
}
