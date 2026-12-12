import { Op, type Sequelize } from 'sequelize'
import { notify } from '../acquisition/engine.js'
import type { JobQueue } from '../jobs/queue.js'
import { Job, Podcast, PodcastEpisode } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { downloadEpisode } from './download.js'
import { applyRetention, refreshPodcast } from './shows.js'

export const PODCAST_REFRESH_JOB = 'podcasts.refresh'
export const PODCAST_DOWNLOAD_JOB = 'podcasts.download'
/** How often the scheduled round looks for shows due a check. Each show has its own interval. */
export const REFRESH_ROUND_EVERY = 15 * 60_000

/** Queues episodes for download. Episodes already queued or downloaded are left alone. */
export async function queueEpisodes(queue: JobQueue, episodeIds: string[]) {
  if (!episodeIds.length) return []
  const rows = await PodcastEpisode.findAll({ where: { id: { [Op.in]: episodeIds }, status: { [Op.in]: ['new', 'failed', 'removed', 'ignored'] } } })
  for (const r of rows) {
    r.set({ status: 'queued', error: null })
    await r.save()
    await queue.enqueue(PODCAST_DOWNLOAD_JOB, { episodeId: r.get('id') })
  }
  return rows.map((r) => r.get('id') as string)
}

export function definePodcastJobs(queue: JobQueue, sequelize: Sequelize, host?: PluginHost, options: { reschedule?: boolean } = {}) {
  queue.define<{ podcastId?: string; force?: boolean }, { checked?: number; found?: number; queued?: number; removed?: number; errors?: string[] }>(PODCAST_REFRESH_JOB, {
    maxAttempts: 1,
    stages: [
      {
        name: 'check',
        async run(ctx) {
          const scheduled = !ctx.payload.podcastId
          try {
            const shows = ctx.payload.podcastId
              ? await Podcast.findAll({ where: { id: ctx.payload.podcastId } })
              : await Podcast.findAll({ where: { [Op.or]: [{ nextCheckAt: null }, { nextCheckAt: { [Op.lte]: new Date() } }] }, order: [['nextCheckAt', 'ASC']], limit: 200 })
            let found = 0
            let queued = 0
            let removed = 0
            const errors: string[] = []
            const news: string[] = []
            for (const show of shows) {
              if (ctx.signal.aborted) break
              const id = show.get('id') as string
              try {
                const r = await refreshPodcast(sequelize, id, { force: ctx.payload.force, signal: ctx.signal })
                found += r.found
                if (r.found) news.push(`${show.get('title')}: ${r.found} new`)
                queued += (await queueEpisodes(queue, r.toDownload)).length
              } catch (err) {
                errors.push(`${show.get('title')}: ${(err as Error).message}`)
                if (!scheduled) throw err
              }
              removed += await applyRetention(id)
            }
            Object.assign(ctx.state, { checked: shows.length, found, queued, removed, errors })
            if (scheduled && news.length) await notify(host, { title: 'New podcast episodes', body: news.slice(0, 10).join('\n') })
          } finally {
            if (scheduled && options.reschedule !== false) await queue.enqueue(PODCAST_REFRESH_JOB, {}, { runAfter: new Date(Date.now() + REFRESH_ROUND_EVERY) })
          }
        }
      }
    ]
  })

  queue.define<{ episodeId: string }, { path?: string }>(PODCAST_DOWNLOAD_JOB, {
    maxAttempts: 3,
    backoff: (attempt) => 5 * 60_000 * 2 ** (attempt - 1),
    stages: [
      {
        name: 'download',
        async run(ctx) {
          try {
            ctx.state.path = await downloadEpisode(ctx.payload.episodeId, ctx.signal)
          } catch (err) {
            if (!ctx.signal.aborted) await PodcastEpisode.update({ status: 'queued', error: (err as Error).message.slice(0, 2000) }, { where: { id: ctx.payload.episodeId } })
            throw err
          }
          const episode = await PodcastEpisode.findByPk(ctx.payload.episodeId)
          if (episode) await applyRetention(episode.get('podcastId') as string)
        }
      }
    ]
  })

  queue.on('failed', (jobId: string) => {
    void (async () => {
      const job = await Job.findByPk(jobId)
      if (job?.get('type') !== PODCAST_DOWNLOAD_JOB) return
      const episodeId = (job.get('payload') as { episodeId?: string }).episodeId
      if (!episodeId) return
      const episode = await PodcastEpisode.findByPk(episodeId)
      if (!episode || !['queued', 'downloading'].includes(episode.get('status') as string)) return
      episode.set({ status: 'failed' })
      await episode.save()
    })().catch(() => undefined)
  })
}

/** Makes sure the regular check round is waiting; called at startup. */
export async function schedulePodcastChecks(queue: JobQueue) {
  const waiting = await Job.count({ where: { type: PODCAST_REFRESH_JOB, status: { [Op.in]: ['queued', 'paused'] } } })
  if (!waiting) await queue.enqueue(PODCAST_REFRESH_JOB, {}, { runAfter: new Date(Date.now() + 3 * 60_000) })
}
