import type { Sequelize } from 'sequelize'
import { INBOX_SCAN_JOB } from '../housekeeping/inbox.js'
import type { JobQueue } from '../jobs/queue.js'
import { Job } from '../model/index.js'
import { indexSoon } from '../search/indexer.js'
import type { FetchLike } from './client.js'
import { defineNoctifluxForgeJob } from './forge.js'
import { defineNoctifluxFlowJob } from './runs.js'

export { NOCTIFLUX_FLOW_JOB, NOCTIFLUX_FORGE_JOB } from './runs.js'

/** Registers the Noctiflux jobs: flow runs on files, and Forge tasks on audiobooks. */
export function defineNoctifluxJobs(queue: JobQueue, sequelize: Sequelize, options: { fetch?: FetchLike } = {}) {
  defineNoctifluxFlowJob(queue, {
    fetch: options.fetch,
    // A converted or unpacked inbox file is picked up by scanning the inbox again.
    onInboxChanged: async () => {
      const waiting = await Job.count({ where: { type: INBOX_SCAN_JOB, status: 'queued' } })
      if (!waiting) await queue.enqueue(INBOX_SCAN_JOB, {})
    },
    // A book now in a new format (MOBI to EPUB) can be searched inside.
    onFileChanged: () => indexSoon(queue)
  })
  defineNoctifluxForgeJob(queue, sequelize, { fetch: options.fetch })
}
