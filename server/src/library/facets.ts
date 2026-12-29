import { Op, type WhereOptions } from 'sequelize'
import { visibleWorkSql, type Access } from '../auth/access.js'
import { tagsAbove } from './tags.js'
import { Edition, Work, WorkGenre, WorkTag } from '../model/index.js'

export interface Facet {
  value: string
  name: string
  books: number
}

/** Choices kept per filter, the ones with most books first. */
const MOST = 500

/** The genres, tags, publishers, languages and years of the books a person can see. */
export async function libraryFacets(access: Access) {
  const sequelize = Work.sequelize!
  const c = (n: string) => sequelize.getQueryInterface().quoteIdentifier(n)
  const visible = visibleWorkSql(access, `w.${c('id')}`, `w.${c('ageRating')}`)
  const ids =
    `SELECT w.${c('id')} FROM ${c('works')} w WHERE (w.${c('status')} IS NULL OR w.${c('status')} NOT IN ('wanted', 'upcoming'))` + (visible ? ` AND ${visible}` : '')
  const seen = { workId: { [Op.in]: sequelize.literal(`(${ids})`) } } as WhereOptions

  const ranked = (list: Facet[]) =>
    list
      .sort((a, b) => b.books - a.books || a.name.localeCompare(b.name))
      .slice(0, MOST)
      .sort((a, b) => a.name.localeCompare(b.name))
  const counted = (rows: unknown[]) => rows as { value: string; name?: string; books: number | string }[]
  const books = [sequelize.fn('COUNT', sequelize.fn('DISTINCT', sequelize.col('workId'))), 'books'] as const

  const genres = counted(await WorkGenre.findAll({ attributes: [['genre', 'value'], [sequelize.fn('MIN', sequelize.col('name')), 'name'], books as never], where: seen, group: ['genre'], raw: true }))
  const tags = counted(await WorkTag.findAll({ attributes: [['tag', 'value'], books as never], where: seen, group: ['tag'], raw: true }))
  // The levels above a tag ("history" for "history/rome") are choices as well, with every book below them.
  const above = new Map<string, Set<string>>()
  const levelled = tags.filter((t) => tagsAbove(t.value).length).map((t) => t.value)
  if (levelled.length) {
    const whole = { [Op.and]: [seen, { tag: { [Op.like]: '%/%' } }] }
    for (const r of (await WorkTag.findAll({ attributes: ['workId', 'tag'], where: whole, raw: true })) as unknown as { workId: string; tag: string }[]) {
      const own = r.tag.replace(/\s*\/\s*/g, '/')
      const up = tagsAbove(r.tag)
      for (const t of up.length ? [...up, own] : []) (above.get(t) ?? above.set(t, new Set()).get(t)!).add(r.workId)
    }
    const tops = [...above.keys()].filter((t) => !t.includes('/'))
    for (let i = 0; i < tops.length; i += 500)
      for (const r of (await WorkTag.findAll({ attributes: ['workId', 'tag'], where: { [Op.and]: [seen, { tag: { [Op.in]: tops.slice(i, i + 500) } }] }, raw: true })) as unknown as { workId: string; tag: string }[]) above.get(r.tag)!.add(r.workId)
  }
  const publishers = counted(await Edition.findAll({ attributes: [['publisher', 'value'], books as never], where: { [Op.and]: [seen, { publisher: { [Op.ne]: null } }] }, group: ['publisher'], raw: true }))

  // A language can be on the book or on a copy of it; each book counts once.
  const languages = new Map<string, Set<string>>()
  const add = (language: unknown, workId: unknown) => {
    const key = String(language ?? '').trim().toLowerCase()
    if (key) (languages.get(key) ?? languages.set(key, new Set()).get(key)!).add(String(workId))
  }
  for (const w of (await Work.findAll({ attributes: ['id', 'language'], where: { [Op.and]: [{ id: { [Op.in]: sequelize.literal(`(${ids})`) } }, { language: { [Op.ne]: null } }] }, raw: true })) as unknown as { id: string; language: string }[])
    add(w.language, w.id)
  for (const e of (await Edition.findAll({ attributes: ['workId', 'language'], where: { [Op.and]: [seen, { language: { [Op.ne]: null } }] }, raw: true })) as unknown as { workId: string; language: string }[])
    add(e.language, e.workId)

  const dated = { [Op.and]: [seen, { releaseDate: { [Op.gte]: '1' } }] }
  const [first, last] = await Promise.all([Edition.min('releaseDate', { where: dated }), Edition.max('releaseDate', { where: dated })])
  const min = parseInt(String(first ?? ''), 10)
  const max = parseInt(String(last ?? ''), 10)

  return {
    genres: ranked(genres.map((g) => ({ value: g.value, name: g.name ?? g.value, books: Number(g.books) }))),
    tags: ranked([
      ...tags.filter((t) => !above.has(t.value) && !tagsAbove(t.value).length).map((t) => ({ value: t.value, name: t.value, books: Number(t.books) })),
      ...[...above].map(([value, set]) => ({ value, name: value, books: set.size }))
    ]),
    publishers: ranked(publishers.filter((p) => p.value).map((p) => ({ value: p.value, name: p.value, books: Number(p.books) }))),
    languages: ranked([...languages].map(([value, set]) => ({ value, name: value, books: set.size }))),
    years: Number.isFinite(min) && Number.isFinite(max) ? { min, max } : null
  }
}
