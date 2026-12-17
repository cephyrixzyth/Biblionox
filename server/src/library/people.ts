import { Op, type Transaction } from 'sequelize'
import { Contributor, NameAlias, Series } from '../model/index.js'
import { personKey, titleKey } from './names.js'

export const aliasKey = (kind: 'contributor' | 'series', name: string) => (kind === 'contributor' ? personKey(name) : titleKey(name)).slice(0, 190)

/**
 * The person with this name: the exact name first, then a name merged into someone else, and
 * only then a new person.
 */
export async function findOrCreateContributor(name: string, transaction?: Transaction): Promise<Contributor> {
  const clean = name.trim()
  const exact = await Contributor.findOne({ where: { name: clean }, transaction })
  if (exact) return exact
  const alias = await NameAlias.findOne({ where: { kind: 'contributor', nameKey: aliasKey('contributor', clean) }, transaction })
  const target = alias ? await Contributor.findByPk(alias.get('targetId') as string, { transaction }) : null
  if (target) return target
  const [c] = await Contributor.findOrCreate({ where: { name: clean }, defaults: { name: clean }, transaction })
  return c
}

/** The series with this name, following merged spellings the same way. */
export async function findOrCreateSeries(name: string, transaction?: Transaction): Promise<Series> {
  const clean = name.trim()
  const exact = await Series.findOne({ where: { name: clean, kind: 'series' }, transaction })
  if (exact) return exact
  const alias = await NameAlias.findOne({ where: { kind: 'series', nameKey: aliasKey('series', clean) }, transaction })
  const target = alias ? await Series.findOne({ where: { id: alias.get('targetId') as string, kind: { [Op.eq]: 'series' } }, transaction }) : null
  if (target) return target
  const [s] = await Series.findOrCreate({ where: { name: clean, kind: 'series' }, defaults: { name: clean }, transaction })
  return s
}
