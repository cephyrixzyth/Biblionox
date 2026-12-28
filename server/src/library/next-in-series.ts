import { Op } from 'sequelize'
import { canSeeHolding, canSeeWork, type Access } from '../auth/access.js'
import { Read, Series, Work, WorkSeries } from '../model/index.js'
import { audioHoldingsOf } from './listening.js'
import { workWhere } from './work-filters.js'

export interface NextInSeries {
  workId: string
  holdingId: string
  seriesName: string
  /** The book's number as written, such as "3". */
  position: string
}

const num = (p: unknown) => {
  const n = parseFloat(String(p ?? ''))
  return Number.isFinite(n) ? n : null
}

/**
 * The audiobook to offer when one ends: the first book after it in its series that this person
 * may see and hasn't finished. A numbered book with no audiobook they can play ends the search,
 * so nobody is sent past a part of the story; a half-numbered extra without one is passed over.
 */
export async function nextInSeries(userId: string, access: Access, workId: string): Promise<NextInSeries | null> {
  if (!(await canSeeWork(access, workId))) return null
  const links = await WorkSeries.findAll({
    attributes: ['seriesId', 'position'],
    where: { workId },
    include: [{ model: Series, as: 'series', attributes: ['name', 'kind'], where: { kind: 'series' } }]
  })
  const named = links.map((l) => ({ id: l.get('seriesId') as string, name: (l.get('series') as Series).get('name') as string, at: num(l.get('position')) }))
  for (const series of named.sort((a, b) => a.name.localeCompare(b.name))) {
    if (series.at === null) continue
    const later = (await WorkSeries.findAll({ attributes: ['workId', 'position'], where: { seriesId: series.id, workId: { [Op.ne]: workId } } }))
      .map((l) => ({ workId: l.get('workId') as string, position: l.get('position') as string | null }))
      .filter((l) => num(l.position) !== null && num(l.position)! > series.at!)
      .sort((a, b) => num(a.position)! - num(b.position)! || a.workId.localeCompare(b.workId))
      .slice(0, 100)
    if (!later.length) continue
    const ids = later.map((l) => l.workId)
    // workWhere also keeps out wanted and upcoming books, and ones this person may not see.
    const seen = await Work.findAll({ attributes: ['id'], where: { [Op.and]: [workWhere({}, userId, access), { id: { [Op.in]: ids } }] } })
    const done = await Work.findAll({ attributes: ['id'], where: { [Op.and]: [workWhere({ status: 'finished' }, userId, access), { id: { [Op.in]: ids } }] } })
    const reads = await Read.findAll({ attributes: ['workId'], where: { userId, outcome: 'finished', workId: { [Op.in]: ids } } })
    const visible = new Set(seen.map((w) => w.get('id') as string))
    const finished = new Set([...done.map((w) => w.get('id') as string), ...reads.map((r) => r.get('workId') as string)])
    for (const book of later) {
      if (!visible.has(book.workId) || finished.has(book.workId)) continue
      for (const holdingId of await audioHoldingsOf(book.workId)) {
        if (await canSeeHolding(access, holdingId)) return { workId: book.workId, holdingId, seriesName: series.name, position: book.position! }
      }
      if (Number.isInteger(num(book.position))) break
    }
  }
  return null
}
