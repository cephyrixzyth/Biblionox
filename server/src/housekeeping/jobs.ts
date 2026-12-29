import { refreshPlannerStats } from '../db/stats.js'
import type { JobQueue } from '../jobs/queue.js'
import { Op } from 'sequelize'
import { AccountLink, AuthSession, Job, ProgressEvent } from '../model/index.js'
import { importCalibreLibrary, type CalibreImportReport } from '../importers/calibre.js'
import { Work } from '../model/index.js'
import { lookUpAuthors } from '../library/author-profile.js'
import { tidyActivity } from '../activity/log.js'
import { evaluateRecentReaders } from '../social/achievements.js'
import { emptyOldTrash } from './duplicates.js'
import { applyMoves, planRename } from './rename.js'
import { sweepMedia } from '../library/work-media.js'
import { tidyUploads } from './uploads.js'

export const RENAME_APPLY_JOB = 'rename.apply'
export const CALIBRE_IMPORT_JOB = 'calibre.import'
export const DB_STATS_JOB = 'db.stats'
export const AUTHORS_JOB = 'authors.look-up'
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
  await AccountLink.destroy({ where: { expiresAt: { [Op.lt]: before(30) } } })
  return { jobs, sessions }
}

/** Days of reading history kept in full, from PROGRESS_HISTORY_DAYS. 0 keeps everything. */
export function fullHistoryDays(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.PROGRESS_HISTORY_DAYS
  if (raw === undefined || raw.trim() === '') return 30
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0
}

/**
 * Thins the log of saved places. A place is saved every few seconds of reading or listening,
 * which is useful for a few weeks (undoing a slip of the finger, seeing where a device was) and
 * dead weight after. Past the full-history days, each book keeps one place per day, the last
 * of that day, plus the very first place it was opened at (trackers date a read from it). The
 * newest place of a book is always the last of its day, so it is never touched. Time read and
 * sittings live in the journal's own tables and are not affected.
 */
export async function thinProgressHistory(now = Date.now(), days = fullHistoryDays(), maxBooks = 500): Promise<number> {
  if (!days) return 0
  const cutoff = new Date(now - days * DAY)
  const db = ProgressEvent.sequelize!
  const pairs = (await ProgressEvent.findAll({
    attributes: ['userId', 'holdingId', [db.fn('COUNT', db.col('id')), 'n']],
    where: { at: { [Op.lt]: cutoff } },
    group: ['userId', 'holdingId'],
    raw: true
  })) as unknown as { userId: string; holdingId: string; n: number | string }[]
  let removed = 0
  // The busiest books first; what doesn't fit in one night waits for the next.
  const busiest = pairs.filter((p) => Number(p.n) > 2).sort((a, b) => Number(b.n) - Number(a.n)).slice(0, maxBooks)
  for (const { userId, holdingId } of busiest) {
    const rows = (await ProgressEvent.findAll({ attributes: ['id', 'at'], where: { userId, holdingId, at: { [Op.lt]: cutoff } }, order: [['at', 'ASC']], raw: true })) as unknown as { id: string; at: Date | string }[]
    const drop: string[] = []
    for (let i = 1; i < rows.length; i++) {
      const day = new Date(rows[i].at).toISOString().slice(0, 10)
      const next = rows[i + 1] ? new Date(rows[i + 1].at).toISOString().slice(0, 10) : null
      if (day === next) drop.push(rows[i].id)
    }
    for (let i = 0; i < drop.length; i += 500) removed += await ProgressEvent.destroy({ where: { id: { [Op.in]: drop.slice(i, i + 500) } } })
  }
  return removed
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

  queue.define<Record<string, never>, { looked?: number; found?: number }>(AUTHORS_JOB, {
    maxAttempts: 1,
    stages: [
      {
        name: 'look-up',
        async run(ctx) {
          Object.assign(ctx.state, await lookUpAuthors({ progress: (share) => ctx.progress(share), stopped: () => ctx.signal.aborted }))
        }
      }
    ]
  })

  // A run asked for by hand carries a payload ({ repeat: false }) and isn't part of the daily schedule.
  queue.every(DB_STATS_JOB, DAY)
  queue.define<{ repeat?: boolean }, Record<string, never>>(DB_STATS_JOB, {
    maxAttempts: 1,
    stages: [
      {
        name: 'analyze',
        async run() {
          await tidyOldRows()
          await thinProgressHistory()
          await emptyOldTrash()
          await tidyUploads()
          await sweepMedia()
          await tidyActivity()
          await evaluateRecentReaders()
          await refreshPlannerStats(Work.sequelize!)
        }
      }
    ]
  })
}

/** Refreshes query statistics soon after startup and then daily. */
export async function scheduleDbStats(queue: JobQueue) {
  await queue.schedule(DB_STATS_JOB, 30_000)
}
