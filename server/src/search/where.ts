import { Work } from '../model/index.js'
import type { ParsedQuery } from './fields.js'

/** The field words as conditions on the outer `Work` row, one for each, all of which must hold. */
export function fieldSql(parsed: ParsedQuery): string[] {
  const sequelize = Work.sequelize!
  const c = (n: string) => sequelize.getQueryInterface().quoteIdentifier(n)
  const id = `${c('Work')}.${c('id')}`
  const like = (column: string, value: string) => `LOWER(${column}) LIKE ${sequelize.escape(`%${value}%`)}`
  const sql = parsed.fields.map(({ field, value }) => {
    if (field === 'title') return `(${like(`${c('Work')}.${c('title')}`, value)} OR ${like(`${c('Work')}.${c('subtitle')}`, value)})`
    if (field === 'author')
      return (
        `${id} IN (SELECT l.${c('workId')} FROM ${c('work_contributors')} l JOIN ${c('contributors')} p ON p.${c('id')} = l.${c('contributorId')} ` +
        `WHERE l.${c('role')} IN ('author', 'writer') AND ${like(`p.${c('name')}`, value)})`
      )
    if (field === 'series') return `${id} IN (SELECT l.${c('workId')} FROM ${c('work_series')} l JOIN ${c('series')} s ON s.${c('id')} = l.${c('seriesId')} WHERE ${like(`s.${c('name')}`, value)})`
    return `${id} IN (SELECT t.${c('workId')} FROM ${c('work_tags')} t WHERE ${like(`t.${c('tag')}`, value)})`
  })
  // A release date is text starting with the year.
  for (const { from, to } of parsed.years) {
    const year = (n: number) => sequelize.escape(String(n).padStart(4, '0'))
    sql.push(
      `${id} IN (SELECT e.${c('workId')} FROM ${c('editions')} e WHERE e.${c('releaseDate')} >= ${year(from)}` +
        (to < 9999 ? ` AND e.${c('releaseDate')} < ${year(to + 1)}` : '') +
        ')'
    )
  }
  return sql
}
