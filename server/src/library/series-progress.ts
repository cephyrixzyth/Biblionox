import type { Access } from '../auth/access.js'
import { Work } from '../model/index.js'
import { seriesGaps } from './series-gaps.js'
import { workWhere, type ReadState } from './work-filters.js'

/**
 * How far one person is through a series: how many of its books they have finished, the next one
 * to read, and the numbers with no book. `works` are the visible ones in reading order; `links`
 * are every book of the series, so a book someone may not see is not reported as missing.
 */
export async function seriesProgress(seriesId: string, links: { workId: string; position: string | null }[], works: Work[], userId: string, access: Access) {
  const ids = async (status?: ReadState) => new Set((await Work.findAll({ attributes: ['id'], where: workWhere({ seriesId, status }, userId, access) })).map((w) => w.get('id') as string))
  // Books only on the wanted list are not there to read, so they are not counted.
  const [have, finished, dropped] = await Promise.all([ids(), ids('finished'), ids('dnf')])
  const readable = works.map((w) => w.get('id') as string).filter((id) => have.has(id))
  const shown = new Set(works.map((w) => w.get('id') as string))
  const highest = Math.max(0, ...links.filter((l) => shown.has(l.workId)).map((l) => Number.parseFloat(l.position ?? '')).filter(Number.isFinite))
  return {
    read: readable.filter((id) => finished.has(id)).length,
    total: readable.length,
    next: readable.find((id) => !finished.has(id) && !dropped.has(id)) ?? null,
    // No hole above the last book shown, so nothing is said about ones kept from this person.
    gaps: seriesGaps(links.map((l) => l.position)).filter((n) => n < highest)
  }
}
