import { col, fn, Op, where, type Transaction } from 'sequelize'
import { filterVisibleWorkIds, type Access } from '../auth/access.js'
import { Series, WorkSeries } from '../model/index.js'
import { findOrCreateSeries } from './people.js'

const bad = (m: string) => Object.assign(new Error(m), { name: 'BadInput' })
const num = (p: unknown) => (Number.isFinite(parseFloat(String(p))) ? parseFloat(String(p)) : Infinity)

/** Whether going up from `from`, series by series, comes to `id`. */
async function leadsTo(from: string | null, id: string, transaction?: Transaction): Promise<boolean> {
  const seen = new Set<string>()
  for (let at = from; at && !seen.has(at); ) {
    if (at === id) return true
    seen.add(at)
    at = ((await Series.findByPk(at, { attributes: ['id', 'parentId'], transaction }))?.get('parentId') as string | null | undefined) ?? null
  }
  return false
}

/** Makes a series part of the one with this name, which is made if there is none, or of none. */
export async function setParent(series: Series, name: unknown, place: unknown) {
  const text = (v: unknown, most: number) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, most) : '')
  const wanted = text(name, 500)
  if (!wanted) return void (await series.update({ parentId: null, parentPlace: null }))
  if (series.get('kind') !== 'series') throw bad('A story arc cannot be part of a series')
  // Typed by a person, so capitals don't matter.
  const parent = (await Series.findOne({ where: { [Op.and]: [{ kind: 'series' }, where(fn('LOWER', col('name')), wanted.toLowerCase())] } })) ?? (await findOrCreateSeries(wanted))
  if (await leadsTo(parent.get('id') as string, series.get('id') as string)) throw bad('A series cannot be part of itself')
  await series.update({ parentId: parent.get('id'), parentPlace: text(place, 20) || null })
}

/** After a merge: what was inside the merged ones is inside the kept one, and nothing goes round in a ring. */
export async function mergeParents(kept: Series, gone: Series[], transaction: Transaction) {
  const id = kept.get('id') as string
  const from = [kept, ...gone].find((s) => s.get('parentId'))
  await Series.update({ parentId: id }, { where: { parentId: { [Op.in]: gone.map((g) => g.get('id') as string) } }, transaction })
  const parentId = (from?.get('parentId') as string | undefined) ?? null
  const ring = !!parentId && (gone.some((g) => g.get('id') === parentId) || (await leadsTo(parentId, id, transaction)))
  await kept.update(ring || !parentId ? { parentId: null, parentPlace: null } : { parentId, parentPlace: from!.get('parentPlace') ?? null }, { transaction })
}

/** The series this one is part of, and those that are part of it, with the books this person may see. */
export async function seriesFamily(series: Series, access: Access) {
  const above = series.get('parentId') ? await Series.findByPk(series.get('parentId') as string, { attributes: ['id', 'name'] }) : null
  // Everything below, level by level: one with no books of its own still shows if a series in it has some.
  const all: Series[] = []
  const seen = new Set([series.get('id') as string])
  for (let level = [...seen]; level.length; ) {
    const rows = (await Series.findAll({ attributes: ['id', 'name', 'parentId', 'parentPlace'], where: { parentId: { [Op.in]: level } } })).filter((s) => !seen.has(s.get('id') as string))
    for (const s of rows) seen.add(s.get('id') as string)
    all.push(...rows)
    level = rows.map((s) => s.get('id') as string)
  }
  const links = all.length ? await WorkSeries.findAll({ attributes: ['seriesId', 'workId', 'position'], where: { seriesId: { [Op.in]: all.map((s) => s.get('id') as string) } } }) : []
  const visible = new Set(await filterVisibleWorkIds(access, [...new Set(links.map((l) => l.get('workId') as string))]))
  const booksOf = (id: string): string[] => [
    ...links
      .filter((l) => l.get('seriesId') === id && visible.has(l.get('workId') as string))
      .sort((a, b) => num(a.get('position')) - num(b.get('position')))
      .map((l) => l.get('workId') as string),
    ...all.filter((s) => s.get('parentId') === id).flatMap((s) => booksOf(s.get('id') as string))
  ]
  const within = all
    .filter((s) => s.get('parentId') === series.get('id'))
    .map((s) => ({ s, books: [...new Set(booksOf(s.get('id') as string))] }))
    .filter(({ books }) => access.unrestricted || books.length)
    .sort((a, b) => num(a.s.get('parentPlace')) - num(b.s.get('parentPlace')) || String(a.s.get('name')).localeCompare(String(b.s.get('name'))))
    .map(({ s, books }) => ({ id: s.get('id'), name: s.get('name'), place: s.get('parentPlace') ?? null, books: books.length, covers: books.slice(0, 3) }))
  return { parent: above ? { id: above.get('id'), name: above.get('name'), place: series.get('parentPlace') ?? null } : null, within }
}
