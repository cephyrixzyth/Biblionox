import type { MetadataCandidate, MetadataQuery } from '@biblionox/sdk'
import type { PluginHost, ScopeContext } from '../plugins/host.js'

/** Below this, a match goes to the review queue instead of being applied. */
export const REVIEW_THRESHOLD = 0.8

export interface MatchResult {
  best: (MetadataCandidate & { provider: string }) | null
  needsReview: boolean
  candidates: (MetadataCandidate & { provider: string })[]
  errors: { provider: string; error: string }[]
}

/**
 * Asks the primary provider first and the enrichers after it. A provider that fails is reported
 * and skipped, so one outage never stops matching.
 */
export async function matchBook(host: PluginHost, query: MetadataQuery, providerOrder: string[], ctx: ScopeContext = {}): Promise<MatchResult> {
  const available: string[] = []
  for (const id of await host.providers('metadata-provider', ctx)) {
    // A provider that names its kinds is only asked about those (no audiobook source for a comic).
    const kinds = (await host.manifestOf(id))?.metadataKinds
    if (!query.kind || !kinds?.length || kinds.includes(query.kind)) available.push(id)
  }
  const order = [...providerOrder.filter((p) => available.includes(p)), ...available.filter((p) => !providerOrder.includes(p))]
  const candidates: MatchResult['candidates'] = []
  const errors: MatchResult['errors'] = []
  for (const provider of order) {
    try {
      const found = await host.invoke<MetadataCandidate[]>(provider, 'metadata-provider', 'search', [query], ctx)
      candidates.push(...found.map((c) => ({ ...c, provider })))
    } catch (err) {
      errors.push({ provider, error: err instanceof Error ? err.message : String(err) })
    }
  }
  const rank = (c: MetadataCandidate & { provider: string }) => (c.confidence ?? 0) - order.indexOf(c.provider) * 0.001
  const best = candidates.slice().sort((a, b) => rank(b) - rank(a))[0] ?? null
  return { best, needsReview: !best || (best.confidence ?? 0) < REVIEW_THRESHOLD, candidates, errors }
}
