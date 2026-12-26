import { fn, col, Op } from 'sequelize'
import { filterVisibleWorkIds, type Access } from '../auth/access.js'
import { Contributor, Work, WorkContributor, WorkSeries, WorkTag } from '../model/index.js'

/** A tag on more books than this says little about any one of them. */
const COMMON_TAG = 2000
/** Rows read for one book at most, however many tags it has. */
const MOST_ROWS = 8000
/** What sharing an author is worth, next to a tag that one book in twenty has. */
const AUTHOR = 3
/** One author fills no more than this much of the list. */
const PER_AUTHOR = 4

export interface Similar {
  workId: string
  score: number
  /** The shared author, by name. */
  author: string | null
  /** Shared tags, the most telling first. */
  tags: string[]
}

const writers = { [Op.in]: ['author', 'writer'] }

/**
 * Books like this one, best first, from what the library already knows: shared tags, where a
 * rare tag counts for more than a common one, and shared authors. Other books of the same series
 * are left out, since the series lists them. Not filtered by who is asking.
 */
export async function similarTo(workId: string): Promise<Similar[]> {
  const found = new Map<string, Similar>()
  const entry = (id: string) => {
    let e = found.get(id)
    if (!e) found.set(id, (e = { workId: id, score: 0, author: null, tags: [] }))
    return e
  }

  const mine = (await WorkTag.findAll({ attributes: ['tag'], where: { workId }, limit: 100 })).map((t) => t.get('tag') as string)
  if (mine.length) {
    const books = await Work.count()
    const counts = (await WorkTag.findAll({ attributes: ['tag', [fn('COUNT', col('tag')), 'n']], where: { tag: { [Op.in]: mine } }, group: ['tag'], raw: true })) as unknown as { tag: string; n: number | string }[]
    const telling = counts
      .map((c) => ({ tag: c.tag, n: Number(c.n) }))
      .filter((c) => c.n > 1 && c.n <= COMMON_TAG)
      .sort((a, b) => a.n - b.n || a.tag.localeCompare(b.tag))
    let rows = 0
    const weight = new Map<string, number>()
    for (const { tag, n } of telling) {
      if ((rows += n) > MOST_ROWS) break
      weight.set(tag, Math.log((books + 1) / n))
    }
    if (weight.size) {
      const shared = (await WorkTag.findAll({ attributes: ['workId', 'tag'], where: { tag: { [Op.in]: [...weight.keys()] }, workId: { [Op.ne]: workId } }, raw: true })) as unknown as { workId: string; tag: string }[]
      for (const s of shared) {
        const e = entry(s.workId)
        e.score += weight.get(s.tag)!
        e.tags.push(s.tag)
      }
      for (const e of found.values()) e.tags.sort((a, b) => weight.get(b)! - weight.get(a)! || a.localeCompare(b))
    }
  }

  const authors = (await WorkContributor.findAll({ attributes: ['contributorId'], where: { workId, role: writers } })).map((c) => c.get('contributorId') as string)
  if (authors.length) {
    const names = new Map((await Contributor.findAll({ attributes: ['id', 'name'], where: { id: { [Op.in]: authors } } })).map((c) => [c.get('id') as string, c.get('name') as string]))
    const theirs = (await WorkContributor.findAll({ attributes: ['workId', 'contributorId'], where: { contributorId: { [Op.in]: authors }, role: writers, workId: { [Op.ne]: workId } }, limit: COMMON_TAG, order: [['workId', 'ASC']], raw: true })) as unknown as { workId: string; contributorId: string }[]
    for (const c of theirs) {
      const e = entry(c.workId)
      if (e.author) continue
      e.author = names.get(c.contributorId) ?? null
      e.score += AUTHOR
    }
  }

  const series = (await WorkSeries.findAll({ attributes: ['seriesId'], where: { workId } })).map((s) => s.get('seriesId') as string)
  if (series.length) for (const s of await WorkSeries.findAll({ attributes: ['workId'], where: { seriesId: { [Op.in]: series } } })) found.delete(s.get('workId') as string)

  return [...found.values()].sort((a, b) => b.score - a.score || (a.workId < b.workId ? -1 : 1))
}

/** The best of them this person may see, with no author taking over the list. */
export async function similarFor(access: Access, workId: string, limit = 12): Promise<Similar[]> {
  const best = (await similarTo(workId)).slice(0, 500)
  const visible = new Set(await filterVisibleWorkIds(access, best.map((b) => b.workId)))
  const byAuthor = new Map<string, number>()
  const out: Similar[] = []
  for (const b of best) {
    if (out.length >= limit) break
    if (!visible.has(b.workId)) continue
    if (b.author) {
      const n = (byAuthor.get(b.author) ?? 0) + 1
      if (n > PER_AUTHOR) continue
      byAuthor.set(b.author, n)
    }
    out.push({ ...b, tags: b.tags.slice(0, 3) })
  }
  return out
}
