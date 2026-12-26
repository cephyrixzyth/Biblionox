import { randomInt } from 'node:crypto'
import { Op, type WhereOptions } from 'sequelize'
import type { Access } from '../auth/access.js'
import { Work, WorkSeries, Series } from '../model/index.js'
import { workWhere, type WorkRules } from './work-filters.js'

export type PickReason =
  | { code: 'reading' | 'paused' | 'want' | 'recent' | 'unread' }
  | { code: 'series'; series: string }

/** Books added within this many days are called new. */
const NEW_DAYS = 30

/**
 * One book, by chance, among those the filters match that are neither finished nor given up on.
 * `skip` holds the ones already offered, the last one last: they are passed over until there is
 * nothing else, and then only the last one is.
 */
export async function pickWork(rules: WorkRules, userId: string, access: Access, skip: string[] = []): Promise<{ workId: string; reason: PickReason } | null> {
  const not = (status: 'finished' | 'dnf') => ({ [Op.not]: workWhere({ status }, userId) }) as WhereOptions
  const pool: WhereOptions[] = [workWhere(rules, userId, access), not('finished'), not('dnf')]
  let workId: string | null = null
  for (const left of [skip, skip.slice(-1), []]) {
    const where = { [Op.and]: left.length ? [...pool, { id: { [Op.notIn]: left } }] : pool }
    const count = await Work.count({ where })
    if (!count) continue
    const row = await Work.findOne({ attributes: ['id'], where, order: [['id', 'ASC']], offset: randomInt(count) })
    workId = (row?.get('id') as string | undefined) ?? null
    if (workId) break
  }
  return workId ? { workId, reason: await reasonFor(workId, userId, access) } : null
}

const is = async (workId: string, rules: WorkRules, userId: string) => (await Work.count({ where: { [Op.and]: [{ id: workId }, workWhere(rules, userId)] } })) > 0

/** Why this one is worth a look: what the person has already done with it, or with its series. */
async function reasonFor(workId: string, userId: string, access: Access): Promise<PickReason> {
  for (const code of ['paused', 'reading', 'want'] as const) if (await is(workId, { status: code }, userId)) return { code }
  for (const link of await WorkSeries.findAll({ where: { workId } })) {
    const seriesId = link.get('seriesId') as string
    if (await Work.count({ where: workWhere({ seriesId, status: 'finished' }, userId, access) })) {
      const series = await Series.findByPk(seriesId, { attributes: ['name'] })
      if (series) return { code: 'series', series: series.get('name') as string }
    }
  }
  return { code: (await is(workId, { addedWithinDays: NEW_DAYS }, userId)) ? 'recent' : 'unread' }
}
