import express, { type Router } from 'express'
import { col, fn, literal, Op, type ModelStatic, type Model } from 'sequelize'
import { requireUser } from '../auth/index.js'
import { AuthSession, Download, Edition, File, Holding, Job, Library, User, WantedItem, Work } from '../model/index.js'
import { adminOnly, wrap } from './util.js'

/** Counting a big library is cheap but not free, and tools ask every few seconds. */
const KEEP_MS = 15_000

type Labels = Record<string, string>
interface Metric {
  name: string
  help: string
  type: 'gauge' | 'counter'
  values: { labels?: Labels; value: number }[]
}

const escapeLabel = (v: string) => v.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"')

/** The Prometheus text format, which every monitoring tool reads. */
export function exposition(metrics: Metric[]): string {
  const out: string[] = []
  for (const m of metrics) {
    out.push(`# HELP ${m.name} ${m.help}`, `# TYPE ${m.name} ${m.type}`)
    for (const v of m.values) {
      const labels = Object.entries(v.labels ?? {}).map(([k, x]) => `${k}="${escapeLabel(x)}"`)
      out.push(`${m.name}${labels.length ? `{${labels.join(',')}}` : ''} ${v.value}`)
    }
  }
  return `${out.join('\n')}\n`
}

/** How many rows there are of each value of a column. Values in `always` are listed at 0 when there are none. */
async function countBy(model: ModelStatic<Model>, column: string, always: string[] = []) {
  const rows = (await model.findAll({ attributes: [column, [fn('COUNT', literal('1')), 'n']], group: [column], raw: true })) as unknown as Record<string, string | number>[]
  const counts = new Map(always.map((v) => [v, 0]))
  for (const r of rows) counts.set(String(r[column]), Number(r.n))
  return [...counts].map(([value, n]) => ({ labels: { [column]: value }, value: n }))
}

async function collect(dialect: string): Promise<Metric[]> {
  const now = new Date()
  const [works, formats, libraries, inLibrary, files, bytes, users, sessions, jobs, wanted, downloads] = await Promise.all([
    Work.count(),
    countBy(Edition, 'format'),
    Library.findAll({ attributes: ['id', 'name', 'type'], order: [['createdAt', 'ASC']] }),
    Holding.findAll({ attributes: ['libraryId', [fn('COUNT', literal('1')), 'n']], where: { libraryId: { [Op.ne]: null } }, group: ['libraryId'], raw: true }) as unknown as Promise<{ libraryId: string; n: number | string }[]>,
    File.count(),
    // Not findOne: SQL Server is then asked to sort a sum by id, and refuses.
    File.findAll({ attributes: [[fn('SUM', col('size')), 'bytes']], raw: true }) as unknown as Promise<{ bytes: number | string | null }[]>,
    User.count(),
    AuthSession.count({ where: { revokedAt: null, expiresAt: { [Op.gt]: now }, lastSeenAt: { [Op.gt]: new Date(now.getTime() - 86_400_000) } } }),
    countBy(Job, 'status', ['queued', 'running', 'failed']),
    countBy(WantedItem, 'status'),
    countBy(Download, 'status')
  ])
  const held = new Map(inLibrary.map((r) => [r.libraryId, Number(r.n)]))
  const gauge = (name: string, help: string, values: Metric['values'] | number): Metric => ({ name: `biblionox_${name}`, help, type: 'gauge', values: typeof values === 'number' ? [{ value: values }] : values })
  return [
    gauge('info', 'Always 1; the labels say what this server runs on.', [{ labels: { database: dialect, node: process.versions.node }, value: 1 }]),
    gauge('books', 'Books in the catalogue.', works),
    gauge('editions', 'Editions of those books, by format.', formats),
    gauge('library_books', 'Copies in each library.', libraries.map((l) => ({ labels: { library: l.get('name') as string, type: l.get('type') as string, id: l.get('id') as string }, value: held.get(l.get('id') as string) ?? 0 }))),
    gauge('files', 'Files in every library.', files),
    gauge('files_bytes', 'Size of those files.', Number(bytes[0]?.bytes ?? 0)),
    gauge('users', 'Accounts.', users),
    gauge('sessions_active', 'Signed-in apps and browsers used in the last day.', sessions),
    gauge('jobs', 'Background jobs the server remembers, by status.', jobs),
    gauge('wanted', 'Wanted books, by status.', wanted),
    gauge('downloads', 'Downloads, by status.', downloads)
  ]
}

/** Read fresh each time: what the server process itself is using. */
function processMetrics(): Metric[] {
  const cpu = process.cpuUsage()
  return [
    { name: 'process_start_time_seconds', help: 'When the server started, in Unix time.', type: 'gauge', values: [{ value: Math.round(Date.now() / 1000 - process.uptime()) }] },
    { name: 'process_cpu_seconds_total', help: 'Processor time used.', type: 'counter', values: [{ value: (cpu.user + cpu.system) / 1e6 }] },
    { name: 'process_resident_memory_bytes', help: 'Memory in use.', type: 'gauge', values: [{ value: process.memoryUsage().rss }] }
  ]
}

/** GET /metrics, for an admin's API key: counts for a monitoring tool. No titles and no names of people. */
export function metricsRouter(dialect: () => string): Router {
  const r = express.Router()
  let kept: { at: number; metrics: Promise<Metric[]> } | null = null
  r.get(
    '/metrics',
    requireUser,
    adminOnly,
    wrap(async (_req, res) => {
      if (!kept || Date.now() - kept.at > KEEP_MS) {
        const metrics = collect(dialect())
        const mine = (kept = { at: Date.now(), metrics })
        metrics.catch(() => {
          if (kept === mine) kept = null
        })
      }
      const text = exposition([...(await kept.metrics), ...processMetrics()])
      res.set('Cache-Control', 'no-store').type('text/plain; version=0.0.4; charset=utf-8').send(text)
    })
  )
  return r
}
