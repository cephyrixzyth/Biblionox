import { Op, type Sequelize } from 'sequelize'
import { filterVisibleWorkIds, holdingAllowed, visibleWorks, type Access } from '../auth/access.js'
import { ComicListSource, Edition, Holding, Series, Work, WorkSeries } from '../model/index.js'

/**
 * Story arcs: a named reading order across issues, possibly from several series. They are kept
 * as series records of kind "arc", with each work's place in the arc as its position.
 */

const position = (p: string | null) => {
  const n = Number(p)
  return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER
}

export async function listArcs(access: Access) {
  const arcs = await Series.findAll({ where: { kind: 'arc' }, order: [['name', 'ASC']] })
  const counts = new Map<string, number>()
  const filled = new Set<string>()
  if (arcs.length) {
    if (!access.unrestricted) for (const l of await WorkSeries.findAll({ where: { seriesId: { [Op.in]: arcs.map((a) => a.get('id') as string) } }, attributes: ['seriesId'] })) filled.add(l.get('seriesId') as string)
    for (const l of await WorkSeries.findAll({
      where: { seriesId: { [Op.in]: arcs.map((a) => a.get('id') as string) } },
      attributes: ['seriesId'],
      include: [{ model: Work, as: 'work', attributes: [], required: true, where: visibleWorks(access, 'work') }]
    }))
      counts.set(l.get('seriesId') as string, (counts.get(l.get('seriesId') as string) ?? 0) + 1)
  }
  // An arc made up only of issues this person may not see isn't named to them either.
  return arcs.filter((a) => counts.has(a.get('id') as string) || !filled.has(a.get('id') as string)).map((a) => ({ id: a.get('id') as string, name: a.get('name') as string, description: (a.get('description') as string | null) ?? null, count: counts.get(a.get('id') as string) ?? 0 }))
}

async function arcRecord(id: string) {
  const arc = await Series.findByPk(id)
  if (!arc || arc.get('kind') !== 'arc') throw new Error('Story arc not found')
  return arc
}

export async function createArc(input: { name?: string; description?: string }) {
  const name = input.name?.trim()
  if (!name) throw new Error('A name is needed')
  const existing = await Series.findOne({ where: { kind: 'arc', name } })
  if (existing) throw new Error('There is already a story arc with that name')
  return Series.create({ name: name.slice(0, 500), kind: 'arc', description: input.description?.trim() || null })
}

export async function updateArc(id: string, input: { name?: string; description?: string | null }) {
  const arc = await arcRecord(id)
  if (input.name !== undefined) {
    const name = input.name.trim()
    if (!name) throw new Error('A name is needed')
    arc.set('name', name.slice(0, 500))
  }
  if (input.description !== undefined) arc.set('description', input.description?.trim() || null)
  await arc.save()
  return arc
}

/** Sets the arc's reading order: the works in the order given, numbered from 1. */
export async function setArcWorks(sequelize: Sequelize, id: string, workIds: string[], access: Access) {
  await arcRecord(id)
  if (!Array.isArray(workIds) || workIds.some((w) => typeof w !== 'string')) throw new Error('Send the works as a list of ids')
  const unique = [...new Set(workIds)]
  if (unique.length > 2000) throw new Error('A story arc can hold up to 2000 issues')
  if ((await filterVisibleWorkIds(access, unique)).length !== unique.length) throw new Error('Some of those works are unavailable to this account')
  const found = unique.length ? await Work.count({ where: { id: { [Op.in]: unique } } }) : 0
  if (found !== unique.length) throw new Error('Some of those works are not in the library')
  await sequelize.transaction(async (transaction) => {
    await WorkSeries.destroy({ where: { seriesId: id }, transaction })
    for (const [i, workId] of unique.entries()) await WorkSeries.create({ workId, seriesId: id, position: String(i + 1) }, { transaction })
  })
}

/** The arc with its works in reading order, each with the local comic copy to open, if any. */
export async function arcJson(id: string, access: Access) {
  const arc = await arcRecord(id)
  const links = await WorkSeries.findAll({ where: { seriesId: id } })
  links.sort((a, b) => position(a.get('position') as string | null) - position(b.get('position') as string | null))
  const works = []
  for (const l of links) {
    const work = await Work.findOne({
      where: { [Op.and]: [{ id: l.get('workId') as string }, visibleWorks(access)] },
      include: [{ model: Edition, as: 'editions', include: [{ model: Holding, as: 'holdings' }] }]
    })
    if (!work) continue
    const holding = ((work.get('editions') as Edition[]) ?? [])
      .filter((e) => e.get('format') === 'comic')
      .flatMap((e) => (e.get('holdings') as Holding[]) ?? [])
      .find((h) => h.get('kind') === 'local' && holdingAllowed(access, h.get('libraryId') as string | null))
    works.push({ workId: work.get('id') as string, title: work.get('title') as string, position: (l.get('position') as string | null) ?? null, holdingId: (holding?.get('id') as string | undefined) ?? null })
  }
  if (links.length && !works.length && !access.unrestricted) throw new Error('Story arc not found')
  const hasCblSource = !access.kidsMode && (await ComicListSource.count({ where: { arcId: id, userId: access.userId } })) > 0
  return {
    id: arc.get('id') as string, name: arc.get('name') as string, description: (arc.get('description') as string | null) ?? null,
    works, hasCblSource, canEdit: access.unrestricted || works.length === links.length
  }
}

export async function removeArc(sequelize: Sequelize, id: string) {
  await arcRecord(id)
  await sequelize.transaction(async (transaction) => {
    await WorkSeries.destroy({ where: { seriesId: id }, transaction })
    await Series.destroy({ where: { id }, transaction })
  })
}
