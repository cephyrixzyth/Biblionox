import { Op, type Sequelize } from 'sequelize'
import type { JobQueue } from '../jobs/queue.js'
import { Job } from '../model/index.js'
import { addFreeBook, type AddResult } from './add.js'
import { prunePrices, type DiscoveryService } from './service.js'

export const DISCOVERY_REFRESH_JOB = 'discovery.refresh'
export const DISCOVERY_ADD_JOB = 'discovery.add'
const EVERY_HOURS = 6

/** Refreshes deals and free books in the background, and adds free books to the library. */
export function defineDiscoveryJobs(queue: JobQueue, sequelize: Sequelize, discovery: DiscoveryService) {
  queue.define<Record<string, never>, Record<string, never>>(DISCOVERY_REFRESH_JOB, {
    maxAttempts: 1,
    stages: [
      {
        name: 'refresh',
        async run() {
          try {
            await discovery.refreshAll()
            await prunePrices()
          } finally {
            // Prices are checked on a schedule even when nobody opens Home, so drops are noticed.
            await queue.enqueue(DISCOVERY_REFRESH_JOB, {}, { runAfter: new Date(Date.now() + EVERY_HOURS * 3_600_000) })
          }
        }
      }
    ]
  })

  queue.define<{ key: string; libraryId?: string | null }, { result?: AddResult }>(DISCOVERY_ADD_JOB, {
    maxAttempts: 2,
    stages: [
      {
        name: 'download',
        async run(ctx) {
          const item = discovery.find(ctx.payload.key)
          if (!item) throw new Error('That book is no longer offered; refresh Home and try again')
          ctx.state.result = await addFreeBook(sequelize, item, { libraryId: ctx.payload.libraryId })
          discovery.forgetOwned()
          // Fill in details and a cover, as for any new book.
          await queue.enqueue('metadata.match-work', { workId: ctx.state.result.workId }).catch(() => undefined)
        }
      }
    ]
  })
}

export async function scheduleDiscovery(queue: JobQueue) {
  if ((process.env.DISCOVERY ?? 'on') === 'off') return
  const waiting = await Job.count({ where: { type: DISCOVERY_REFRESH_JOB, status: { [Op.in]: ['queued', 'paused', 'running'] } } })
  if (!waiting) await queue.enqueue(DISCOVERY_REFRESH_JOB, {}, { runAfter: new Date(Date.now() + 5 * 60_000) })
}
