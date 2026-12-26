import { Op, type Sequelize } from 'sequelize'
import type { JobQueue } from '../jobs/queue.js'
import { Download, Follow, Job, WantedItem, Work } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { closeArrivedRequests, watchArrivals } from './arrivals.js'
import { autoSearch } from './engine.js'
import { feedSync } from './feed.js'
import { refreshFollow } from './follow.js'
import { importDownload } from './import.js'
import { checkDownloads } from './monitor.js'
import { today } from './wanted.js'

export const SEARCH_JOB = 'acquire.search'
export const SEARCH_MISSING_JOB = 'acquire.search-missing'
export const FEED_JOB = 'acquire.feed'
export const FOLLOWS_JOB = 'acquire.follows'
export const MONITOR_JOB = 'acquire.monitor'
export const IMPORT_JOB = 'acquire.import'
export const REQUESTS_JOB = 'acquire.requests'

const MINUTE = 60_000
export const FEED_EVERY = 15 * MINUTE
export const SEARCH_MISSING_EVERY = 6 * 60 * MINUTE
export const FOLLOWS_EVERY = 24 * 60 * MINUTE
export const REQUESTS_EVERY = 30 * MINUTE

const need = (host: PluginHost | undefined) => {
  if (!host) throw new Error('Plugins are not available')
  return host
}

async function enqueueOnce(queue: JobQueue, type: string, payload: Record<string, unknown> = {}, runAfter?: Date) {
  const waiting = await Job.count({ where: { type, status: { [Op.in]: ['queued', 'paused'] } } })
  if (!waiting) await queue.enqueue(type, payload, runAfter ? { runAfter } : {})
}

/** Lines up the next search for a book whose download failed, when its wait is over. */
async function searchAgain(queue: JobQueue, wantedId: string) {
  const next = (await WantedItem.findByPk(wantedId))?.get('nextSearchAt') as Date | null | undefined
  await queue.enqueue(SEARCH_JOB, { wantedId }, next ? { runAfter: new Date(next) } : {})
}

/** Flips upcoming books whose release day has come to wanted. Returns their ids. */
export async function releaseDue() {
  const due = await WantedItem.findAll({ where: { status: 'upcoming', releaseDate: { [Op.lte]: today() } } })
  for (const w of due) {
    w.set('status', 'wanted')
    await w.save()
    await Work.update({ status: 'wanted' }, { where: { id: w.get('workId'), status: 'upcoming' } })
  }
  return due.map((w) => w.get('id') as string)
}

export function defineAcquisitionJobs(queue: JobQueue, sequelize: Sequelize, host: PluginHost | undefined, providerOrder: () => string[], options: { reschedule?: boolean } = {}) {
  if (options.reschedule !== false) {
    queue.every(SEARCH_MISSING_JOB, SEARCH_MISSING_EVERY)
    queue.every(FEED_JOB, FEED_EVERY)
    queue.every(FOLLOWS_JOB, FOLLOWS_EVERY)
    queue.every(REQUESTS_JOB, REQUESTS_EVERY)
  }
  watchArrivals(host)

  queue.define<{ wantedId: string; manual?: boolean }, { grabbed?: string | null; reason?: string }>(SEARCH_JOB, {
    maxAttempts: 2,
    stages: [
      {
        name: 'search',
        async run(ctx) {
          Object.assign(ctx.state, await autoSearch(need(host), ctx.payload.wantedId, { manual: ctx.payload.manual }))
        }
      }
    ]
  })

  queue.define<Record<string, never>, { searched?: number; grabbed?: number }>(SEARCH_MISSING_JOB, {
    maxAttempts: 1,
    stages: [
      {
        name: 'search',
        async run(ctx) {
          const before = new Date(Date.now() - SEARCH_MISSING_EVERY)
          const rows = await WantedItem.findAll({
            where: {
              status: 'wanted',
              [Op.and]: [
                { [Op.or]: [{ lastSearchedAt: null }, { lastSearchedAt: { [Op.lt]: before } }] },
                { [Op.or]: [{ nextSearchAt: null }, { nextSearchAt: { [Op.lte]: new Date() } }] }
              ]
            },
            order: [['lastSearchedAt', 'ASC']],
            limit: 500
          })
          let searched = 0
          let grabbed = 0
          for (const [i, w] of rows.entries()) {
            // Books being held back don't use up the round's searches.
            if (ctx.signal.aborted || searched >= 50) break
            try {
              const r = await autoSearch(need(host), w.get('id') as string)
              if (!r.held) searched++
              if (r.grabbed) grabbed++
            } catch {
              // Keep going; the item is tried again next round.
              searched++
            }
            await ctx.progress((i + 1) / rows.length)
          }
          ctx.state.searched = searched
          ctx.state.grabbed = grabbed
        }
      }
    ]
  })

  queue.define<Record<string, never>, { grabbed?: number; errors?: string[] }>(FEED_JOB, {
    maxAttempts: 1,
    stages: [
      {
        name: 'feed',
        async run(ctx) {
          const r = await feedSync(need(host))
          ctx.state.grabbed = r.grabbed
          ctx.state.errors = r.errors
        }
      }
    ]
  })

  queue.define<{ followId?: string }, { ready?: string[]; added?: number }>(FOLLOWS_JOB, {
    maxAttempts: 1,
    stages: [
      {
        name: 'refresh',
        async run(ctx) {
          const follows = ctx.payload.followId ? [ctx.payload.followId] : (await Follow.findAll({ attributes: ['id'] })).map((f) => f.get('id') as string)
          const ready = new Set<string>(ctx.payload.followId ? [] : await releaseDue())
          let added = 0
          for (const id of follows) {
            if (ctx.signal.aborted) break
            try {
              const r = await refreshFollow(sequelize, need(host), id, providerOrder())
              added += r.added
              for (const w of r.ready) ready.add(w)
            } catch {
              // One author's lookup failing doesn't stop the rest.
            }
          }
          ctx.state.ready = [...ready]
          ctx.state.added = added
        }
      },
      {
        name: 'queue searches',
        async run(ctx) {
          for (const wantedId of ctx.state.ready ?? []) await queue.enqueue(SEARCH_JOB, { wantedId })
        }
      }
    ]
  })

  queue.define<Record<string, never>, { completed?: number; research?: number }>(MONITOR_JOB, {
    maxAttempts: 1,
    stages: [
      {
        name: 'check',
        async run(ctx) {
          const r = await checkDownloads(need(host))
          for (const c of r.completed) await queue.enqueue(IMPORT_JOB, { downloadId: c.id, seeding: c.seeding })
          for (const wantedId of r.research) await searchAgain(queue, wantedId)
          ctx.state.completed = r.completed.length
          ctx.state.research = r.research.length
        }
      }
    ]
  })

  // Catches what adding a copy didn't: a title corrected later, or a server stopped in between.
  queue.define<Record<string, never>, { closed?: number }>(REQUESTS_JOB, {
    maxAttempts: 1,
    stages: [
      {
        name: 'requests',
        async run(ctx) {
          ctx.state.closed = await closeArrivedRequests(host)
        }
      }
    ]
  })

  queue.define<{ downloadId: string; seeding?: boolean }, { imported?: boolean }>(IMPORT_JOB, {
    // Importing twice would file the book twice; a failure waits for a person (or the next grab).
    maxAttempts: 1,
    stages: [
      {
        name: 'import',
        async run(ctx) {
          const r = await importDownload(sequelize, host, ctx.payload.downloadId, ctx.payload.seeding)
          ctx.state.imported = r.imported
          if (r.research) await searchAgain(queue, r.research)
        }
      }
    ]
  })
}

/** Makes sure each regular acquisition job is waiting; called at startup. */
export async function scheduleAcquisition(queue: JobQueue) {
  await queue.schedule(FEED_JOB, 2 * MINUTE)
  await queue.schedule(SEARCH_MISSING_JOB, 5 * MINUTE)
  await queue.schedule(FOLLOWS_JOB, 3 * MINUTE)
  await queue.schedule(REQUESTS_JOB, 4 * MINUTE)
}

/**
 * Checks the download clients every so often while anything is downloading. It only queues a
 * job when there is something to check, so an idle server adds nothing to the job list.
 */
export function watchDownloads(queue: JobQueue, everyMs = 30_000) {
  const timer = setInterval(() => {
    void (async () => {
      const active = await Download.count({ where: { status: { [Op.in]: ['sent', 'downloading'] } } })
      if (active) await enqueueOnce(queue, MONITOR_JOB)
    })().catch(() => undefined)
  }, everyMs)
  timer.unref()
  return () => clearInterval(timer)
}
