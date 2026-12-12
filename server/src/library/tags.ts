import { Op } from 'sequelize'
import { WorkTag } from '../model/index.js'

/** A tag as stored and matched: trimmed, lower case, at most 120 characters. */
export const normalTag = (t: string) => t.trim().replace(/\s+/g, ' ').toLowerCase().slice(0, 120)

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
