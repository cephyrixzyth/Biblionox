import { refreshPlannerStats } from '../db/stats.js'
import type { JobQueue } from '../jobs/queue.js'
import { Job } from '../model/index.js'
import { importCalibreLibrary, type CalibreImportReport } from '../importers/calibre.js'
import { Work } from '../model/index.js'
import { applyMoves, planRename } from './rename.js'

export const RENAME_APPLY_JOB = 'rename.apply'
export const CALIBRE_IMPORT_JOB = 'calibre.import'
export const DB_STATS_JOB = 'db.stats'
const DAY = 24 * 60 * 60 * 1000

export function defineHousekeepingJobs(queue: JobQueue) {
  queue.define<{ libraryId?: string; workIds?: string[]; template?: string }, { batchId?: string | null; moved?: number }>(RENAME_APPLY_JOB, {
    // Moving files twice is never what anyone wants; a failure waits for a person.
    maxAttempts: 1,
    stages: [
      {
        name: 'move',
        async run(ctx) {
          const plan = await planRename(ctx.payload)
          const batch = await applyMoves(Work.sequelize!, plan.moves)
          ctx.state.batchId = (batch?.get('id') as string) ?? null
          ctx.state.moved = (batch?.get('count') as number) ?? 0
        }
      }
    ]
  })

  queue.define<{ folder: string; libraryId: string }, { report?: CalibreImportReport }>(CALIBRE_IMPORT_JOB, {
    maxAttempts: 1,
    stages: [
      {
        name: 'import',
        async run(ctx) {
          ctx.state.report = await importCalibreLibrary(Work.sequelize!, ctx.payload.folder, ctx.payload.libraryId)
          await refreshPlannerStats(Work.sequelize!)
        }
      }
    ]
  })

  queue.define<{ repeat?: boolean }, Record<string, never>>(DB_STATS_JOB, {
    maxAttempts: 1,
    stages: [
      {
        name: 'analyze',
        async run(ctx) {
          await refreshPlannerStats(Work.sequelize!)
          if (ctx.payload.repeat !== false) await queue.enqueue(DB_STATS_JOB, {}, { runAfter: new Date(Date.now() + DAY) })
        }
      }
    ]
  })
}

/** Refreshes query statistics soon after startup and then daily. */
export async function scheduleDbStats(queue: JobQueue) {
  const waiting = await Job.count({ where: { type: DB_STATS_JOB, status: ['queued', 'running', 'paused'] } })
  if (!waiting) await queue.enqueue(DB_STATS_JOB, {}, { runAfter: new Date(Date.now() + 30_000) })
}
