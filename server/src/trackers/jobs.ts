import { Op } from 'sequelize'
import type { JobQueue } from '../jobs/queue.js'
import { onProgress } from '../library/progress.js'
import { Job, TrackerAccount } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { applyPending } from './history.js'
import { syncAccount, type SyncResult } from './sync.js'

export const TRACKER_SYNC_JOB = 'trackers.sync'

/** Minutes between scheduled rounds; TRACKER_SYNC_MINUTES overrides the hour. */
const every = () => Math.max(5, Number(process.env.TRACKER_SYNC_MINUTES ?? 60)) * 60_000

/** Minutes from a first page or minute read to a sync of that person's accounts; 0 leaves it to the hourly round. */
const soon = () => {
  const n = Number(process.env.TRACKER_PROGRESS_MINUTES ?? 10)
  return Number.isFinite(n) && n > 0 ? Math.max(1, n) * 60_000 : 0
}

/**
 * Queues a sync of each of the person's sending accounts a few minutes from now, unless one is
 * already waiting. Everything read until it runs goes along, so a long session sends one update
 * per wait instead of one per page.
 */
export async function syncSoon(queue: JobQueue, userId: string, delay = soon()) {
  if (!delay) return
  const accounts = (await TrackerAccount.findAll({ where: { userId, status: 'linked' } })).filter((a) => (a.get('options') as { push?: boolean } | null)?.push !== false)
  if (!accounts.length) return
  const waiting = await Job.findAll({ attributes: ['payload'], where: { type: TRACKER_SYNC_JOB, status: 'queued' } })
  const named = new Set(waiting.map((j) => (j.get('payload') as { accountId?: string }).accountId))
  for (const a of accounts) if (!named.has(a.get('id') as string)) await queue.enqueue(TRACKER_SYNC_JOB, { accountId: a.get('id') }, { runAfter: new Date(Date.now() + delay) })
}

/**
 * "trackers.sync": one account when the payload names it, else every linked account, after
 * applying imported history to books that have arrived since. A scheduled round queues the next.
 */
export function defineTrackerJobs(queue: JobQueue, host: PluginHost | undefined, options: { reschedule?: boolean } = {}) {
  // Players save every few seconds; within one wait only the first save needs to look anything up.
  const until = new Map<string, number>()
  onProgress(async (userId) => {
    const delay = soon()
    const now = Date.now()
    if (!delay || (until.get(userId) ?? 0) > now) return
    until.set(userId, now + delay)
    try {
      await syncSoon(queue, userId, delay)
    } catch (err) {
      until.delete(userId)
      throw err
    }
  })
  queue.define<{ accountId?: string; full?: boolean }, { results?: Record<string, SyncResult | { error: string }>; applied?: number }>(TRACKER_SYNC_JOB, {
    maxAttempts: 1,
    stages: [
      {
        name: 'sync',
        async run(ctx) {
          const scheduled = !ctx.payload.accountId
          try {
            if (!host) throw new Error('Plugins are not available')
            if (scheduled) ctx.state.applied = await applyPending()
            const accounts = ctx.payload.accountId ? await TrackerAccount.findAll({ where: { id: ctx.payload.accountId } }) : await TrackerAccount.findAll({ where: { status: 'linked' } })
            const results: Record<string, SyncResult | { error: string }> = {}
            for (const a of accounts) {
              if (ctx.signal.aborted) break
              try {
                results[a.get('id') as string] = await syncAccount(host, a.get('id') as string, { full: ctx.payload.full })
              } catch (err) {
                results[a.get('id') as string] = { error: err instanceof Error ? err.message : String(err) }
                if (!scheduled) throw err
              }
            }
            ctx.state.results = results
          } finally {
            if (scheduled && options.reschedule !== false) await queue.enqueue(TRACKER_SYNC_JOB, {}, { runAfter: new Date(Date.now() + every()) })
          }
        }
      }
    ]
  })
}

/** Makes sure the regular round is waiting; called at startup. */
export async function scheduleTrackerSync(queue: JobQueue) {
  const waiting = await Job.findAll({ where: { type: TRACKER_SYNC_JOB, status: { [Op.in]: ['queued', 'paused'] } } })
  if (!waiting.some((j) => !(j.get('payload') as { accountId?: string }).accountId)) await queue.enqueue(TRACKER_SYNC_JOB, {}, { runAfter: new Date(Date.now() + 5 * 60_000) })
}
