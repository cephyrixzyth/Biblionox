import type { JobQueue } from '../jobs/queue.js'
import { recordProgress } from '../library/progress.js'
import { Device, Job, KosyncProgress } from '../model/index.js'
import { fileForDocument, hashAllFiles } from './document-hash.js'
import { placeFromKoreader } from './place/index.js'
import { defineSendJobs } from './send.js'

export const HASH_FILES_JOB = 'device.hash-files'

/** How long to leave a document that matches no book before looking through the files again. */
const LOOK_AGAIN = 6 * 3600_000

/** Asks for a hashing run, unless one is already waiting. */
export async function hashSoon(queue: JobQueue) {
  if (!(await Job.count({ where: { type: HASH_FILES_JOB, status: 'queued' } }))) await queue.enqueue(HASH_FILES_JOB, {})
}

/** After a scan: only worth it when someone uses KOReader. */
export async function hashSoonForReaders(queue: JobQueue) {
  if (await Device.count({ where: { kind: 'kosync' } })) await hashSoon(queue)
}

/**
 * KOReader sent a position for a document that matches no book. It may be a book added since the
 * last run, or one that isn't in the library at all, so later pushes only ask again after a while.
 */
export async function hashForUnknown(queue: JobQueue, firstTime: boolean) {
  if (!firstTime) {
    const last = await Job.findOne({ where: { type: HASH_FILES_JOB }, order: [['createdAt', 'DESC']] })
    if (last && Date.now() - new Date(last.get('createdAt') as Date).getTime() < LOOK_AGAIN) return
  }
  await hashSoon(queue)
}

/** Gives positions that came in before their book was known to the book, as of when they were sent. */
export async function linkWaiting(): Promise<number> {
  let linked = 0
  for (const row of await KosyncProgress.findAll({ where: { holdingId: null } })) {
    const file = await fileForDocument(row.get('document') as string)
    if (!file) continue
    const holdingId = file.holdingId
    const fraction = Number(row.get('percentage'))
    const place = await placeFromKoreader(file.path, row.get('progress') as string)
    const event = await recordProgress({
      userId: row.get('userId') as string,
      holdingId,
      fraction,
      locator: place ?? JSON.stringify({ type: 'koreader', progress: row.get('progress') }),
      finished: fraction >= 1,
      device: String(row.get('device')).slice(0, 120),
      at: new Date(Number(row.get('timestamp')) * 1000)
    })
    await row.update({ holdingId, eventId: event.get('id') })
    linked++
  }
  return linked
}

/** Background jobs for device sync. */
export function defineDeviceJobs(queue: JobQueue) {
  // "device.hash-files": KOReader's ids for every readable file, so its positions match books.
  queue.define<Record<string, never>, { hashed?: number; linked?: number }>(HASH_FILES_JOB, {
    stages: [
      {
        name: 'hash',
        async run(ctx) {
          ctx.state.hashed = await hashAllFiles((done, total) => ctx.progress(total ? done / total : 1))
          ctx.state.linked = await linkWaiting()
        }
      }
    ]
  })
  defineSendJobs(queue)
}
