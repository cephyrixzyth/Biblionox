import { Op } from 'sequelize'
import type { JobQueue } from '../jobs/queue.js'
import { Job, TrackerAccount } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { applyPending } from './history.js'
import { syncAccount, type SyncResult } from './sync.js'

export const TRACKER_SYNC_JOB = 'trackers.sync'

/** Minutes between scheduled rounds; TRACKER_SYNC_MINUTES overrides the hour. */
const every = () => Math.max(5, Number(process.env.TRACKER_SYNC_MINUTES ?? 60)) * 60_000

/**
 * "trackers.sync": one account when the payload names it, else every linked account, after
 * applying imported history to books that have arrived since. A scheduled round queues the next.
 */
export function defineTrackerJobs(queue: JobQueue, host: PluginHost | undefined, options: { reschedule?: boolean } = {}) {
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
