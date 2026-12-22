import type { AlignJobStatus } from '@biblionox/sdk'
import type { JobQueue } from '../jobs/queue.js'
import { File, ReadAlong } from '../model/index.js'
import type { AlignerClient } from './client.js'
import { encodePayload } from './store.js'

interface Payload extends Record<string, unknown> {
  readAlongId: string
  /** How often to ask the alignment service for progress, in milliseconds. */
  pollMs?: number
}

interface State extends Record<string, unknown> {
  remoteId?: string
}

/** The alignment service's job id: changes with the inputs, so new files never reuse old work. */
export const remoteJobId = (row: ReadAlong) => `ra-${row.get('id')}-${String(row.get('inputKey')).slice(0, 12)}`

async function requestFor(row: ReadAlong) {
  const ids = row.get('audioFileIds') as string[]
  const [text, ...audio] = await Promise.all([File.findByPk(row.get('textFileId') as string), ...ids.map((id) => File.findByPk(id))])
  if (!text || audio.some((f) => !f)) throw new Error('A file of this read-along is no longer in the library')
  const byId = new Map(audio.map((f) => [f!.get('id') as string, f!]))
  return {
    id: remoteJobId(row),
    epubPath: text.get('path') as string,
    audioPaths: ids.map((id) => byId.get(id)!.get('path') as string),
    language: row.get('language') as string
  }
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(t)
      // Taken off again each time: a long alignment asks thousands of times.
      signal.removeEventListener('abort', done)
      resolve()
    }
    const t = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })

/** How many checks in a row may fail before the job gives up: the service or the network may be away for a while. */
const MAX_MISSED_CHECKS = 30

/**
 * "readalong.align": sends the book to the alignment service, follows its progress and stores the
 * sync map. The service does the heavy work and keeps its own resumable stages, so a restart of
 * either side picks up where it stopped.
 */
export function defineReadAlongJobs(queue: JobQueue, aligner: AlignerClient | null) {
  const need = () => {
    if (!aligner) throw new Error('Read-along is not set up: ALIGNER_URL is empty')
    return aligner
  }
  const load = async (id: string) => {
    const row = await ReadAlong.findByPk(id)
    if (!row) throw new Error('This read-along was deleted')
    return row
  }

  queue.define<Payload, State>('readalong.align', {
    // Alignment can take hours; a failure is shown rather than retried automatically.
    maxAttempts: 1,
    stages: [
      {
        name: 'submit',
        async run(ctx) {
          const row = await load(ctx.payload.readAlongId)
          const req = await requestFor(row)
          await need().submit(req)
          ctx.state.remoteId = req.id
          await row.update({ stage: 'queued', progress: 0 })
        }
      },
      {
        name: 'wait',
        async run(ctx) {
          const client = need()
          const row = await load(ctx.payload.readAlongId)
          const id = ctx.state.remoteId ?? remoteJobId(row)
          let resubmitted = false
          let missed = 0
          for (;;) {
            if (ctx.signal.aborted) {
              // Cancelling here cancels there too; a pause or shutdown leaves the service working.
              if (ctx.signal.reason === 'cancel') await client.cancel(id)
              return
            }
            let st: AlignJobStatus | null
            try {
              st = await client.status(id)
              missed = 0
            } catch (err) {
              // Hours of work are not thrown away over one unanswered question.
              if (++missed > MAX_MISSED_CHECKS) throw err
              await sleep(ctx.payload.pollMs ?? 5000, ctx.signal)
              continue
            }
            // Unknown to the service (it restarted) or ended badly before: send it again once. The
            // service skips the stages it already finished.
            if (!st || (!resubmitted && (st.status === 'failed' || st.status === 'cancelled'))) {
              if (resubmitted) throw new Error('The alignment service lost this job')
              resubmitted = true
              st = await client.submit(await requestFor(row))
            }
            if (st.status === 'failed') throw new Error(st.error ?? 'Alignment failed')
            if (st.status === 'cancelled') throw new Error('Alignment was cancelled on the alignment service')
            await row.update({ stage: st.stage ?? st.status, progress: st.progress })
            await ctx.progress(st.progress)
            if (st.status === 'done') return
            await sleep(ctx.payload.pollMs ?? 5000, ctx.signal)
          }
        }
      },
      {
        name: 'collect',
        async run(ctx) {
          const client = need()
          const row = await load(ctx.payload.readAlongId)
          const id = ctx.state.remoteId ?? remoteJobId(row)
          const result = await client.result(id)
          await row.update({
            status: 'ready',
            stage: null,
            progress: 1,
            model: result.map.model,
            stats: result.map.stats,
            data: encodePayload(result)
          })
          // The service's working files (mostly the audio analysis) are no longer needed.
          await client.remove(id).catch(() => undefined)
        }
      }
    ]
  })
}
