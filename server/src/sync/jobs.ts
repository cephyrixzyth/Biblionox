import type { JobQueue } from '../jobs/queue.js'
import { hashAllFiles } from './document-hash.js'
import { defineSendJobs } from './send.js'

/** Background jobs for device sync. */
export function defineDeviceJobs(queue: JobQueue) {
  // "device.hash-files": KOReader's ids for every readable file, so its positions match books.
  queue.define<Record<string, never>, { hashed?: number }>('device.hash-files', {
    stages: [
      {
        name: 'hash',
        async run(ctx) {
          ctx.state.hashed = await hashAllFiles((done, total) => ctx.progress(total ? done / total : 1))
        }
      }
    ]
  })
  defineSendJobs(queue)
}
