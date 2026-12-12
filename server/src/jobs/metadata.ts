import type { MetadataCandidate } from '@biblionox/sdk'
import { applyMatch } from '../library/book-metadata.js'
import { matchBook } from '../library/match.js'
import { loadWork, queryFor } from '../library/work-query.js'
import { writeWorkFiles, type FileWriteResult } from '../library/write-files.js'
import { Edition, Holding, Library } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import type { JobQueue } from './queue.js'

export const WRITE_FILES_JOB = 'metadata.write-files'

/** True when any library holding this work asks for details to be written into the files. */
export async function writesFiles(workId: string) {
  const work = await loadWork(workId)
  return ((work.get('editions') as Edition[]) ?? []).some((e) =>
    ((e.get('holdings') as Holding[]) ?? []).some((h) => !!((h.get('library') as Library | null)?.get('settings') as { writeMetadata?: boolean } | null)?.writeMetadata)
  )
}

/**
 * "metadata.match-work": search the providers for this kind of book (audiobook, comic, manga or
 * book), then store what the best one said. A weak best match waits for someone to choose.
 * "metadata.write-files": write the book's details into its files.
 */
export function defineMetadataJobs(queue: JobQueue, host: PluginHost, providerOrder: () => string[]) {
  queue.define<{ workId: string }, { best?: MetadataCandidate & { provider: string }; needsReview?: boolean; errors?: unknown[] }>(
    'metadata.match-work',
    {
      stages: [
        {
          name: 'search',
          async run(ctx) {
            const work = await loadWork(ctx.payload.workId)
            const result = await matchBook(host, queryFor(work), providerOrder())
            ctx.state.best = result.best ?? undefined
            ctx.state.needsReview = result.needsReview
            ctx.state.errors = result.errors
          }
        },
        {
          name: 'apply',
          async run(ctx) {
            const best = ctx.state.best
            // Low-confidence matches wait in the review queue; nothing is stored until someone confirms.
            if (!best || ctx.state.needsReview) return
            await applyMatch(ctx.payload.workId, best, providerOrder())
            if (await writesFiles(ctx.payload.workId)) await queue.enqueue(WRITE_FILES_JOB, { workId: ctx.payload.workId })
          }
        }
      ]
    }
  )

  queue.define<{ workId: string }, { results?: FileWriteResult[] }>(WRITE_FILES_JOB, {
    maxAttempts: 1,
    stages: [
      {
        name: 'write',
        async run(ctx) {
          ctx.state.results = await writeWorkFiles(ctx.payload.workId, providerOrder())
          const failed = ctx.state.results.filter((r) => r.outcome === 'failed')
          if (failed.length) throw new Error(failed.map((f) => `${f.name}: ${f.reason}`).join('; '))
        }
      }
    ]
  })
}
