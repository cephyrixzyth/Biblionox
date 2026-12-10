import { Op, type Order, type WhereOptions } from 'sequelize'
import { FORMATS, Work, type Format } from '../model/index.js'
import { inLibrary } from './in-library.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const READ_STATES = ['unread', 'reading', 'finished'] as const
export type ReadState = (typeof READ_STATES)[number]
export const WORK_SORTS = ['title', 'added'] as const
export type WorkSort = (typeof WORK_SORTS)[number]

/** A filter over the library: what a smart shelf saves, and what the library list accepts. */
export interface WorkRules {
  q?: string
  libraryId?: string
  format?: Format
  status?: ReadState
  authorId?: string
  seriesId?: string
  /** Only books added in the last this many days. */
  addedWithinDays?: number
  sort?: WorkSort
}

/** Checks rules from a request or a saved shelf, keeping only what is understood. Throws a readable message. */
export function cleanRules(input: unknown): WorkRules {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const rules: WorkRules = {}
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
  const q = text(raw.q)
  if (q) rules.q = q.slice(0, 200)
  for (const key of ['libraryId', 'authorId', 'seriesId'] as const) {
    const v = text(raw[key])
    if (!v) continue
    if (!UUID.test(v)) throw new Error(`${key} isn't a valid id`)
    rules[key] = v
  }
  const format = text(raw.format)
  if (format) {
    if (!(FORMATS as readonly string[]).includes(format)) throw new Error(`format must be one of ${FORMATS.join(', ')}`)
    rules.format = format as Format
  }
  const status = text(raw.status)
  if (status) {
    if (!(READ_STATES as readonly string[]).includes(status)) throw new Error(`status must be one of ${READ_STATES.join(', ')}`)
    rules.status = status as ReadState
  }
  if (raw.addedWithinDays !== undefined && raw.addedWithinDays !== null && raw.addedWithinDays !== '') {
    const days = Number(raw.addedWithinDays)
    if (!Number.isInteger(days) || days < 1 || days > 36500) throw new Error('addedWithinDays must be a whole number of days')
    rules.addedWithinDays = days
  }
  const sort = text(raw.sort)
  if (sort) {
    if (!(WORK_SORTS as readonly string[]).includes(sort)) throw new Error(`sort must be one of ${WORK_SORTS.join(', ')}`)
    rules.sort = sort as WorkSort
  }
  return rules
}

/**
 * The works a filter matches, as a condition on the outer `Work` row. Every part is a subquery,
 * so the database counts and pages by itself however large the library is.
 */
export function workWhere(rules: WorkRules, userId: string): WhereOptions {
  const sequelize = Work.sequelize!
  const c = (n: string) => sequelize.getQueryInterface().quoteIdentifier(n)
  const id = `${c('Work')}.${c('id')}`
  const like = sequelize.getDialect() === 'postgres' ? Op.iLike : Op.like
  // Books that are only on the wanted list (no copy yet) live on the Wanted page.
  const parts: WhereOptions[] = [{ [Op.or]: [{ status: null }, { status: { [Op.notIn]: ['wanted', 'upcoming'] } }] }]
  if (rules.q) parts.push({ title: { [like]: `%${rules.q.replace(/[%_]/g, '')}%` } })
  if (rules.libraryId) parts.push(inLibrary(rules.libraryId))
  if (rules.format) {
    parts.push(sequelize.literal(`${id} IN (SELECT e.${c('workId')} FROM ${c('editions')} e WHERE e.${c('format')} = ${sequelize.escape(rules.format)})`))
  }
  if (rules.authorId) {
    parts.push(
      sequelize.literal(
        `${id} IN (SELECT l.${c('workId')} FROM ${c('work_contributors')} l WHERE l.${c('contributorId')} = ${sequelize.escape(rules.authorId)} AND l.${c('role')} IN ('author', 'writer'))`
      )
    )
  }
  if (rules.seriesId) {
    parts.push(sequelize.literal(`${id} IN (SELECT l.${c('workId')} FROM ${c('work_series')} l WHERE l.${c('seriesId')} = ${sequelize.escape(rules.seriesId)})`))
  }
  if (rules.addedWithinDays) parts.push({ createdAt: { [Op.gte]: new Date(Date.now() - rules.addedWithinDays * 86_400_000) } })
  if (rules.status) {
    const user = sequelize.escape(userId)
    // Works with any position saved by this user.
    const started =
      `SELECT ed.${c('workId')} FROM ${c('progress_events')} p JOIN ${c('holdings')} h ON h.${c('id')} = p.${c('holdingId')} ` +
      `JOIN ${c('editions')} ed ON ed.${c('id')} = h.${c('editionId')} WHERE p.${c('userId')} = ${user}`
    // Works where the newest position on one of its copies says finished.
    const finished =
      `${started} AND p.${c('finished')} = ${sequelize.getDialect() === 'postgres' ? 'TRUE' : '1'} AND p.${c('at')} = ` +
      `(SELECT MAX(x.${c('at')}) FROM ${c('progress_events')} x WHERE x.${c('userId')} = p.${c('userId')} AND x.${c('holdingId')} = p.${c('holdingId')})`
    if (rules.status === 'unread') parts.push(sequelize.literal(`${id} NOT IN (${started})`))
    if (rules.status === 'finished') parts.push(sequelize.literal(`${id} IN (${finished})`))
    if (rules.status === 'reading') parts.push(sequelize.literal(`${id} IN (${started}) AND ${id} NOT IN (${finished})`))
  }
  return { [Op.and]: parts }
}

export function workOrder(sort: WorkSort | undefined): Order {
  return sort === 'added' ? [['createdAt', 'DESC'], ['id', 'ASC']] : [['sortTitle', 'ASC'], ['id', 'ASC']]
}
