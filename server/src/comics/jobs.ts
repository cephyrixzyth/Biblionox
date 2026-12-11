import { Op, type Sequelize } from 'sequelize'
import { notify } from '../acquisition/engine.js'
import type { JobQueue } from '../jobs/queue.js'
import { ComicChapter, ComicFollow, Job } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { stageFile, stagePages, workDirFor, type ChapterJobState } from './download.js'
import { checkFollow } from './follow.js'
import { rmSync } from 'node:fs'

export const COMIC_CHECK_JOB = 'comics.check'
export const COMIC_DOWNLOAD_JOB = 'comics.download'
/** How often the scheduled round looks for followed series that are due a check. */
export const CHECK_ROUND_EVERY = 60 * 60_000

const need = (host: PluginHost | undefined) => {
  if (!host) throw new Error('Plugins are not available')
  return host
}

/** Queues chapters for download. Chapters already queued or downloaded are left alone. */
export async function queueChapters(queue: JobQueue, chapterIds: string[]) {
  const rows = await ComicChapter.findAll({ where: { id: { [Op.in]: chapterIds }, status: { [Op.in]: ['wanted', 'new', 'failed', 'skipped', 'waiting', 'ignored'] } } })
  for (const r of rows) {
    r.set({ status: 'queued', error: null, reason: null })
    await r.save()
    await queue.enqueue(COMIC_DOWNLOAD_JOB, { chapterId: r.get('id') })
  }
  return rows.map((r) => r.get('id') as string)
}

export function defineComicJobs(queue: JobQueue, sequelize: Sequelize, host: PluginHost | undefined, options: { reschedule?: boolean } = {}) {
  queue.define<{ followId?: string }, { checked?: number; found?: number; queued?: number; errors?: string[] }>(COMIC_CHECK_JOB, {
    maxAttempts: 1,
    stages: [
      {
        name: 'check',
        async run(ctx) {
          const scheduled = !ctx.payload.followId
          try {
            const follows = ctx.payload.followId
              ? await ComicFollow.findAll({ where: { id: ctx.payload.followId } })
              : await ComicFollow.findAll({ where: { [Op.or]: [{ nextCheckAt: null }, { nextCheckAt: { [Op.lte]: new Date() } }] }, order: [['nextCheckAt', 'ASC']], limit: 200 })
            let found = 0
            let queued = 0
            const errors: string[] = []
            const news: string[] = []
            for (const f of follows) {
              if (ctx.signal.aborted) break
              try {
                const r = await checkFollow(need(host), f.get('id') as string)
                found += r.found
                if (r.found) news.push(`${f.get('title')}: ${r.found} new`)
                queued += (await queueChapters(queue, r.ready)).length
              } catch (err) {
                errors.push(`${f.get('title')}: ${(err as Error).message}`)
                if (!scheduled) throw err
              }
            }
            Object.assign(ctx.state, { checked: follows.length, found, queued, errors })
            if (scheduled && news.length) await notify(host, { event: 'comics.new-chapters', title: 'New chapters', body: news.slice(0, 10).join('\n'), link: '#/following' })
          } finally {
            if (scheduled && options.reschedule !== false) await queue.enqueue(COMIC_CHECK_JOB, {}, { runAfter: new Date(Date.now() + CHECK_ROUND_EVERY) })
          }
        }
      }
    ]
  })

  // A failed stage is recorded on the chapter; the job tries again with a growing pause.
  const guard =
    (fn: (chapterId: string, state: ChapterJobState, signal: AbortSignal) => Promise<unknown>) =>
    async (ctx: { payload: { chapterId: string }; state: ChapterJobState; signal: AbortSignal; attempt?: number }) => {
      try {
        await fn(ctx.payload.chapterId, ctx.state, ctx.signal)
      } catch (err) {
        if (ctx.signal.aborted) throw err
        const row = await ComicChapter.findByPk(ctx.payload.chapterId)
        if (row) {
          row.set({ error: (err as Error).message.slice(0, 2000), attempts: (row.get('attempts') as number) + 1 })
          await row.save()
        }
        throw err
      }
    }

  queue.define<{ chapterId: string }, ChapterJobState>(COMIC_DOWNLOAD_JOB, {
    maxAttempts: 3,
    backoff: (attempt) => 5 * 60_000 * 2 ** (attempt - 1),
    stages: [
      { name: 'pages', run: guard((id, state, signal) => stagePages(need(host), id, state, signal)) },
      { name: 'file', run: guard((id, state) => stageFile(sequelize, id, state)) }
    ]
  })

  queue.on('failed', (jobId: string) => {
    void (async () => {
      const job = await Job.findByPk(jobId)
      if (job?.get('type') !== COMIC_DOWNLOAD_JOB) return
      const chapterId = (job.get('payload') as { chapterId?: string }).chapterId
      if (!chapterId) return
      await ComicChapter.update({ status: 'failed' }, { where: { id: chapterId, status: { [Op.in]: ['queued', 'downloading'] } } })
      rmSync(workDirFor(chapterId), { recursive: true, force: true })
    })().catch(() => undefined)
  })
}

/** Makes sure the regular check round is waiting; called at startup. */
export async function scheduleComicChecks(queue: JobQueue) {
  const waiting = await Job.count({ where: { type: COMIC_CHECK_JOB, status: { [Op.in]: ['queued', 'paused'] } } })
  if (!waiting) await queue.enqueue(COMIC_CHECK_JOB, {}, { runAfter: new Date(Date.now() + 4 * 60_000) })
}
