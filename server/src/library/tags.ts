import { Op } from 'sequelize'
import { WorkTag } from '../model/index.js'

/** A tag as stored and matched: trimmed, lower case, at most 120 characters. A slash makes a level: "history/rome". */
export const normalTag = (t: string) => t.trim().replace(/\s+/g, ' ').toLowerCase().slice(0, 120)

/** The levels above a tag, top first. A slash in "24/7" or "n/a" makes no levels. */
export function tagsAbove(tag: string): string[] {
  const parts = tag.split('/').map((p) => p.trim())
  if (parts.length < 2 || parts.some((p) => !/^\p{L}.+/u.test(p))) return []
  return parts.slice(1).map((_, i) => parts.slice(0, i + 1).join('/'))
}

/** SQL true for a tag column that is one of these, or a level below one of them. */
export function tagSql(column: string, tags: string[]): string {
  const q = (s: string) => WorkTag.sequelize!.escape(s)
  // Tags from files often have spaces around the slash; both ways of writing it are the same tag.
  const spaced = (t: string) => t.replace(/\s*\/\s*/g, ' / ')
  const names = [...new Set(tags.flatMap((t) => [t, t.replace(/\s*\/\s*/g, '/'), spaced(t)]))]
  const below = names.flatMap((t) => [`${t}/`, `${t} /`]).map((t) => `${column} LIKE ${q(`${t.replace(/[!%_[]/g, '!$&')}%`)} ESCAPE '!'`)
  return `(${[`${column} IN (${names.map(q).join(', ')})`, ...below].join(' OR ')})`
}

export function cleanTags(input: unknown): string[] {
  if (!Array.isArray(input)) throw new Error('tags must be a list')
  return [...new Set(input.map((t) => normalTag(String(t))).filter(Boolean))].slice(0, 200)
}

/** Adds tags a work doesn't have yet. */
export async function addWorkTags(workId: string, tags: string[]) {
  const wanted = [...new Set(tags.map(normalTag).filter(Boolean))]
  if (!wanted.length) return
  const have = new Set((await WorkTag.findAll({ where: { workId }, attributes: ['tag'] })).map((t) => t.get('tag') as string))
  const add = wanted.filter((t) => !have.has(t))
  if (add.length) await WorkTag.bulkCreate(add.map((tag) => ({ workId, tag, createdAt: new Date() })))
}

/** Replaces a work's tags with exactly these. */
export async function setWorkTags(workId: string, tags: string[]) {
  const wanted = cleanTags(tags)
  await WorkTag.destroy({ where: { workId, ...(wanted.length ? { tag: { [Op.notIn]: wanted } } : {}) } })
  await addWorkTags(workId, wanted)
  return wanted
}

export async function workTags(workId: string): Promise<string[]> {
  return (await WorkTag.findAll({ where: { workId }, attributes: ['tag'], order: [['tag', 'ASC']] })).map((t) => t.get('tag') as string)
}
