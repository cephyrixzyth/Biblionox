import { tagSql } from './tags.js'
import { Op, type Order, type WhereOptions } from 'sequelize'
import { FORMATS, Work, type Format } from '../model/index.js'
import { visibleWorks, type Access } from '../auth/access.js'
import { ddcPrefix, lccPrefix } from './classification.js'
import { inLibrary } from './in-library.js'
import { hasFields, parseQuery } from '../search/fields.js'
import { correctQuery } from '../search/forgive.js'
import { fieldSql } from '../search/where.js'
import { UUID } from '../ids.js'


// unread, reading and finished come from progress unless the person set a status themselves;
// want, paused and dnf are only ever set by hand.
export const READ_STATES = ['unread', 'want', 'reading', 'paused', 'finished', 'dnf'] as const
export type ReadState = (typeof READ_STATES)[number]
export const WORK_SORTS = ['title', 'author', 'added', 'rating', 'ddc', 'lcc'] as const
export type WorkSort = (typeof WORK_SORTS)[number]

/** A filter over the library: what a smart shelf saves, and what the library list accepts. */
export interface WorkRules {
  q?: string
  libraryId?: string
  format?: Format
  status?: ReadState
  authorId?: string
  seriesId?: string
  /** Books with any of these genres; likewise tags, publishers and languages. Different filters must all match. */
  genres?: string[]
  tags?: string[]
  publishers?: string[]
  languages?: string[]
  /** Books with a copy published in or after this year, and up to and including that one. */
  yearFrom?: number
  yearTo?: number
  /** Only books added in the last this many days. */
  addedWithinDays?: number
  /** Only books the person marked as a favourite. */
  favourite?: boolean
  /** Only books the person rated at least this (0.25 to 5). */
  minRating?: number
  /** Books whose Dewey number starts with this, and those in this Library of Congress class. */
  ddc?: string
  lcc?: string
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
  for (const key of ['genres', 'tags', 'publishers', 'languages'] as const) {
    const given = raw[key] === undefined || raw[key] === null ? [] : Array.isArray(raw[key]) ? (raw[key] as unknown[]) : [raw[key]]
    let values = [...new Set(given.map((v) => text(v)?.slice(0, 255)).filter((v): v is string => !!v))]
    // Genres, tags and languages are matched in lower case; a publisher's name exactly as it is written.
    if (key !== 'publishers') values = [...new Set(values.map((v) => v.toLowerCase()))]
    if (values.length) rules[key] = values.slice(0, 50)
  }
  for (const key of ['yearFrom', 'yearTo'] as const) {
    if (raw[key] === undefined || raw[key] === null || raw[key] === '') continue
    const year = Number(raw[key])
    if (!Number.isInteger(year) || year < 1 || year > 9999) throw new Error(`${key} must be a year`)
    rules[key] = year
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
  if (raw.favourite === true || raw.favourite === 'true' || raw.favourite === '1') rules.favourite = true
  if (raw.minRating !== undefined && raw.minRating !== null && raw.minRating !== '') {
    const min = Number(raw.minRating)
    if (!Number.isFinite(min) || min < 0.25 || min > 5) throw new Error('minRating must be between 0.25 and 5')
    rules.minRating = min
  }
  const ddc = text(raw.ddc)
  if (ddc) {
    rules.ddc = ddcPrefix(ddc)
    if (!rules.ddc) throw new Error('ddc must be the start of a Dewey number, such as 82 or 823.9')
  }
  const lcc = text(raw.lcc)
  if (lcc) {
    if (!lccPrefix(lcc)) throw new Error('lcc must be a Library of Congress class, such as Q, QA or QA76')
    rules.lcc = lcc.toUpperCase().replace(/\s+/g, '')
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
export function workWhere(rules: WorkRules, userId: string, access?: Access): WhereOptions {
  const sequelize = Work.sequelize!
  const c = (n: string) => sequelize.getQueryInterface().quoteIdentifier(n)
  const id = `${c('Work')}.${c('id')}`
  const like = sequelize.getDialect() === 'postgres' ? Op.iLike : Op.like
  // Books that are only on the wanted list (no copy yet) live on the Wanted page.
  const parts: WhereOptions[] = [{ [Op.or]: [{ status: null }, { status: { [Op.notIn]: ['wanted', 'upcoming'] } }] }]
  if (access && !access.unrestricted) parts.push(visibleWorks(access))
  if (rules.q) {
    // Field words (author:, year: and so on) each add a condition; what is left is looked for in the title.
    const parsed = parseQuery(rules.q)
    const title = parsed.rest.replace(/[%_]/g, '')
    if (title || !hasFields(parsed)) parts.push({ title: { [like]: `%${title}%` } })
    parts.push(...fieldSql(parsed).map((sql) => sequelize.literal(sql)))
  }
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
  const among = (values: string[]) => values.map((v) => sequelize.escape(v)).join(', ')
  if (rules.genres?.length) parts.push(sequelize.literal(`${id} IN (SELECT g.${c('workId')} FROM ${c('work_genres')} g WHERE g.${c('genre')} IN (${among(rules.genres)}))`))
  if (rules.tags?.length) parts.push(sequelize.literal(`${id} IN (SELECT t.${c('workId')} FROM ${c('work_tags')} t WHERE ${tagSql(`t.${c('tag')}`, rules.tags)})`))
  if (rules.publishers?.length) parts.push(sequelize.literal(`${id} IN (SELECT e.${c('workId')} FROM ${c('editions')} e WHERE e.${c('publisher')} IN (${among(rules.publishers)}))`))
  if (rules.languages?.length) {
    const list = among(rules.languages)
    parts.push(sequelize.literal(`(LOWER(${c('Work')}.${c('language')}) IN (${list}) OR ${id} IN (SELECT e.${c('workId')} FROM ${c('editions')} e WHERE LOWER(e.${c('language')}) IN (${list})))`))
  }
  if (rules.yearFrom || rules.yearTo) {
    // Release dates are text starting with the year, so they compare as text; one copy has to fit both ends.
    const year = (n: number) => sequelize.escape(String(n).padStart(4, '0'))
    const ends = [`e.${c('releaseDate')} IS NOT NULL`]
    if (rules.yearFrom) ends.push(`e.${c('releaseDate')} >= ${year(rules.yearFrom)}`)
    if (rules.yearTo && rules.yearTo < 9999) ends.push(`e.${c('releaseDate')} < ${year(rules.yearTo + 1)}`)
    parts.push(sequelize.literal(`${id} IN (SELECT e.${c('workId')} FROM ${c('editions')} e WHERE ${ends.join(' AND ')})`))
  }
  if (rules.ddc) parts.push({ ddc: { [Op.like]: `${rules.ddc}%` } })
  if (rules.lcc) parts.push({ lccSort: { [Op.like]: `${lccPrefix(rules.lcc)}%` } })
  if (rules.addedWithinDays) parts.push({ createdAt: { [Op.gte]: new Date(Date.now() - rules.addedWithinDays * 86_400_000) } })
  const user = sequelize.escape(userId)
  const states = (cond: string) => `SELECT s.${c('workId')} FROM ${c('work_user_states')} s WHERE s.${c('userId')} = ${user} AND ${cond}`
  const truthy = sequelize.getDialect() === 'postgres' ? 'TRUE' : '1'
  if (rules.favourite) parts.push(sequelize.literal(`${id} IN (${states(`s.${c('favourite')} = ${truthy}`)})`))
  if (rules.minRating) parts.push(sequelize.literal(`${id} IN (${states(`s.${c('rating')} >= ${Number(rules.minRating)}`)})`))
  if (rules.status) {
    // Works with any position saved by this user.
    const started =
      `SELECT ed.${c('workId')} FROM ${c('progress_events')} p JOIN ${c('holdings')} h ON h.${c('id')} = p.${c('holdingId')} ` +
      `JOIN ${c('editions')} ed ON ed.${c('id')} = h.${c('editionId')} WHERE p.${c('userId')} = ${user}`
    // Works where the newest position on one of its copies says finished.
    const finished =
      `${started} AND p.${c('finished')} = ${truthy} AND p.${c('at')} = ` +
      `(SELECT MAX(x.${c('at')}) FROM ${c('progress_events')} x WHERE x.${c('userId')} = p.${c('userId')} AND x.${c('holdingId')} = p.${c('holdingId')})`
    // A status the person set wins over what progress says.
    const set = (status: string) => `${id} IN (${states(`s.${c('status')} = ${sequelize.escape(status)}`)})`
    const unset = `${id} NOT IN (${states(`s.${c('status')} IS NOT NULL`)})`
    if (rules.status === 'unread') parts.push(sequelize.literal(`${id} NOT IN (${started}) AND ${unset}`))
    if (rules.status === 'finished') parts.push(sequelize.literal(`(${set('finished')} OR (${id} IN (${finished}) AND ${unset}))`))
    if (rules.status === 'reading') parts.push(sequelize.literal(`(${set('reading')} OR (${id} IN (${started}) AND ${id} NOT IN (${finished}) AND ${unset}))`))
    if (rules.status === 'want' || rules.status === 'paused' || rules.status === 'dnf') parts.push(sequelize.literal(set(rules.status)))
  }
  return { [Op.and]: parts }
}

/** A book's author as it files: the sort name of the first one by the alphabet, or nothing. */
export function authorKey() {
  const sequelize = Work.sequelize!
  const c = (n: string) => sequelize.getQueryInterface().quoteIdentifier(n)
  return (
    `(SELECT MIN(LOWER(COALESCE(p.${c('sortName')}, p.${c('name')}))) FROM ${c('work_contributors')} l JOIN ${c('contributors')} p ON p.${c('id')} = l.${c('contributorId')} ` +
    `WHERE l.${c('workId')} = ${c('Work')}.${c('id')} AND l.${c('role')} IN ('author', 'writer'))`
  )
}

export function workOrder(sort: WorkSort | undefined, userId?: string): Order {
  if (sort === 'author') {
    const sequelize = Work.sequelize!
    const key = authorKey()
    // Books with no author last.
    return [
      [sequelize.literal(`CASE WHEN ${key} IS NULL THEN 1 ELSE 0 END`), 'ASC'],
      [sequelize.literal(key), 'ASC'],
      ['sortTitle', 'ASC'],
      ['id', 'ASC']
    ] as Order
  }
  if (sort === 'rating' && userId) {
    const sequelize = Work.sequelize!
    const c = (n: string) => sequelize.getQueryInterface().quoteIdentifier(n)
    const rating = `(SELECT MAX(s.${c('rating')}) FROM ${c('work_user_states')} s WHERE s.${c('userId')} = ${sequelize.escape(userId)} AND s.${c('workId')} = ${c('Work')}.${c('id')})`
    // Highest first, unrated last, on every database (not all of them know NULLS LAST).
    return [
      [sequelize.literal(`CASE WHEN ${rating} IS NULL THEN 1 ELSE 0 END`), 'ASC'],
      [sequelize.literal(rating), 'DESC'],
      ['sortTitle', 'ASC'],
      ['id', 'ASC']
    ] as Order
  }
  if (sort === 'ddc' || sort === 'lcc') {
    const sequelize = Work.sequelize!
    const q = (n: string) => sequelize.getQueryInterface().quoteIdentifier(n)
    const column = sort === 'ddc' ? 'ddc' : 'lccSort'
    // As they stand on the shelf; books with no number last.
    return [
      [sequelize.literal(`CASE WHEN ${q('Work')}.${q(column)} IS NULL THEN 1 ELSE 0 END`), 'ASC'],
      [column, 'ASC'],
      ['sortTitle', 'ASC'],
      ['id', 'ASC']
    ] as Order
  }
  return sort === 'added' ? [['createdAt', 'DESC'], ['id', 'ASC']] : [['sortTitle', 'ASC'], ['id', 'ASC']]
}

/**
 * The rules as asked, or with small typing slips in the search put right when nothing matches as
 * written. Every list of the Library page goes through this, so they agree with each other.
 */
export async function forgiving(rules: WorkRules, userId: string, access: Access): Promise<{ rules: WorkRules; where: WhereOptions; total: number; corrected?: string }> {
  const where = workWhere(rules, userId, access)
  const total = await Work.count({ where })
  const corrected = !total && rules.q ? await correctQuery(rules.q, access) : null
  if (corrected) {
    const better = { ...rules, q: corrected }
    const betterWhere = workWhere(better, userId, access)
    const found = await Work.count({ where: betterWhere })
    if (found) return { rules: better, where: betterWhere, total: found, corrected }
  }
  return { rules, where, total }
}
