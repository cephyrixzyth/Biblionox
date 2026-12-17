import type { WorkDetail } from '@biblionox/api-client'

export interface FurtherPlace {
  holdingId: string
  format: string
  fraction: number
  device: string | null
  at: string
}

/**
 * A place further on in another format or copy of the same book: listening on the phone moves
 * the audiobook ahead of the ebook, so the ebook offers to jump there (and the other way round).
 * Small differences (under 2%) and finished copies don't count.
 */
export function furtherElsewhere(work: WorkDetail, holdingId: string, here: number): FurtherPlace | null {
  let best: FurtherPlace | null = null
  for (const e of work.editions) {
    if (e.format === 'physical') continue
    for (const h of e.holdings) {
      const p = work.progress?.[h.id]
      if (h.id === holdingId || !p || p.finished) continue
      if (p.fraction <= here + 0.02 || p.fraction >= 0.995) continue
      if (!best || p.fraction > best.fraction) best = { holdingId: h.id, format: e.format, fraction: p.fraction, device: p.device, at: p.at }
    }
  }
  return best
}
