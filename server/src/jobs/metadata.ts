import type { MetadataCandidate } from '@biblionox/sdk'
import { matchBook } from '../library/match.js'
import { recordProvider } from '../library/metadata.js'
import { Contributor, Work, WorkContributor } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import type { JobQueue } from './queue.js'

const FIELDS: (keyof MetadataCandidate)[] = ['title', 'subtitle', 'description', 'publisher', 'publishedDate', 'language', 'subjects', 'coverUrl']

/** "metadata.match-work": search providers for one work, then store what they said. */
export function defineMetadataJobs(queue: JobQueue, host: PluginHost, providerOrder: () => string[]) {
  queue.define<{ workId: string }, { best?: MetadataCandidate & { provider: string }; needsReview?: boolean; errors?: unknown[] }>(
    'metadata.match-work',
    {
      stages: [
        {
          name: 'search',
          async run(ctx) {
            const work = await Work.findByPk(ctx.payload.workId, {
              include: [{ model: WorkContributor, as: 'credits', include: [{ model: Contributor, as: 'contributor' }] }]
            })
            if (!work) throw new Error('Work not found')
            const author = ((work.get('credits') as WorkContributor[]) ?? []).find((c) => c.get('role') === 'author')
            const result = await matchBook(host, {
              title: work.get('title') as string,
              author: author ? ((author.get('contributor') as Contributor).get('name') as string) : undefined
            }, providerOrder())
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
            for (const field of FIELDS) {
              if (best[field] !== undefined) await recordProvider('work', ctx.payload.workId, best.provider, field, best[field])
            }
          }
        }
      ]
    }
  )
}
