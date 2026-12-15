import { refreshPlannerStats } from '../db/stats.js'
import type { JobQueue } from '../jobs/queue.js'
import { Op } from 'sequelize'
import { AuthSession, Job } from '../model/index.js'
import { importCalibreLibrary, type CalibreImportReport } from '../importers/calibre.js'
import { Work } from '../model/index.js'
import { applyMoves, planRename } from './rename.js'

export const RENAME_APPLY_JOB = 'rename.apply'
export const CALIBRE_IMPORT_JOB = 'calibre.import'
export const DB_STATS_JOB = 'db.stats'
const DAY = 24 * 60 * 60 * 1000
const KEPT_JOB_TYPES = ['pdf.ocr']

/**
 * Clears out rows nobody will look at again. Every podcast check, tracker sync and scan leaves a
 * job row, and every sign-in a session row; left alone they grow for as long as the server runs
 * and slow the Jobs page and each request's session check. Finished and cancelled jobs go after
 * two weeks, failed ones after two months (long enough to read why), and sessions a month after
 * they expired or were signed out.
 */
export async function tidyOldRows(now = Date.now()): Promise<{ jobs: number; sessions: number }> {
  const before = (days: number) => new Date(now - days * DAY)
  // A searchable PDF is found through the job that made it, so those rows stay.
  const type = { [Op.notIn]: KEPT_JOB_TYPES }
  const jobs =
    (await Job.destroy({ where: { type, status: ['done', 'cancelled'], finishedAt: { [Op.lt]: before(14) } } })) +
    (await Job.destroy({ where: { type, status: 'failed', finishedAt: { [Op.lt]: before(60) } } }))
  const sessions = await AuthSession.destroy({ where: { [Op.or]: [{ expiresAt: { [Op.lt]: before(30) } }, { revokedAt: { [Op.lt]: before(30) } }] } })
  return { jobs, sessions }
}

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
          await tidyOldRows()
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
