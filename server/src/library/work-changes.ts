import { Op } from 'sequelize'
import { Contributor, Edition, EditionContributor, MetadataValue, Series, Work, WorkChange, WorkContributor, WorkSeries } from '../model/index.js'
import { syncGenres } from './genres.js'
import { setWorkTags, workTags } from './tags.js'

/** Changes kept for each book. */
const KEPT = 20

export interface ChangeNote {
  kind: 'edit' | 'match'
  /** The person's name; nothing for a change made on its own. */
  by?: string | null
  /** The source a match came from. */
  from?: string | null
}

/** One book's details, in parts that can each be put back alone. */
type Parts = Record<string, unknown>
type Credit = { contributorId: string; role: string; position: number }

const WORK_FIELDS = ['title', 'sortTitle', 'subtitle', 'description', 'language', 'externalIds', 'ddc', 'lcc', 'lccSort'] as const
const EDITION_FIELDS = ['publisher', 'releaseDate', 'isbn', 'asin'] as const
const credit = (c: WorkContributor | EditionContributor): Credit => ({ contributorId: c.get('contributorId') as string, role: c.get('role') as string, position: c.get('position') as number })
const inOrder = <T>(list: T[]) => list.sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1))

async function partsOf(workId: string): Promise<Parts> {
  const work = await Work.findByPk(workId)
  if (!work) throw new Error('Work not found')
  const parts: Parts = {
    work: Object.fromEntries(WORK_FIELDS.map((f) => [f, work.get(f) ?? null])),
    tags: await workTags(workId),
    credits: inOrder((await WorkContributor.findAll({ where: { workId } })).map(credit)),
    series: inOrder((await WorkSeries.findAll({ where: { workId } })).map((s) => ({ seriesId: s.get('seriesId') as string, position: (s.get('position') as string | null) ?? null })))
  }
  for (const v of await MetadataValue.findAll({ where: { entityType: 'work', entityId: workId } })) parts[`value:${v.get('field')}:${v.get('source')}`] = v.get('value')
  const editions = await Edition.findAll({ where: { workId } })
  const credits = await EditionContributor.findAll({ where: { editionId: { [Op.in]: editions.map((e) => e.get('id') as string) } } })
  for (const e of editions) {
    parts[`edition:${e.get('id')}`] = Object.fromEntries(EDITION_FIELDS.map((f) => [f, e.get(f) ?? null]))
    parts[`narrators:${e.get('id')}`] = inOrder(credits.filter((c) => c.get('editionId') === e.get('id')).map(credit))
  }
  return parts
}

/** Runs a change to a book's details and keeps what it replaced, so it can be undone. */
export async function keepingBefore<T>(workId: string, note: ChangeNote, change: () => Promise<T>): Promise<T> {
  const before = await partsOf(workId)
  const result = await change()
  const after = await partsOf(workId)
  const replaced: Parts = {}
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) replaced[key] = before[key] ?? null
  if (!Object.keys(replaced).length) return result
  const last = ((await WorkChange.max('seq', { where: { workId } })) as number | null) ?? 0
  await WorkChange.create({ workId, seq: last + 1, kind: note.kind, by: note.by?.slice(0, 100) ?? null, from: note.from?.slice(0, 80) ?? null, before: replaced })
  await WorkChange.destroy({ where: { workId, seq: { [Op.lte]: last + 1 - KEPT } } })
  return result
}

/** The changes that can be undone, newest first, with the fields each one touched. */
export async function changesOf(workId: string) {
  const list = await WorkChange.findAll({ where: { workId }, order: [['seq', 'DESC']] })
  return list.map((c) => ({
    id: c.get('id') as string,
    kind: c.get('kind') as ChangeNote['kind'],
    by: c.get('by') as string | null,
    from: c.get('from') as string | null,
    at: c.get('createdAt') as Date,
    fields: [...new Set(Object.keys(c.get('before') as Parts).flatMap((k) => (k.startsWith('value:') ? [k.split(':')[1]] : [])))]
  }))
}

/** Puts back what the latest change replaced. Anything changed since by other means stays. */
export async function undoChange(workId: string, changeId: string) {
  const latest = await WorkChange.findOne({ where: { workId }, order: [['seq', 'DESC']] })
  if (!latest) throw new Error('There is nothing to undo')
  if (latest.get('id') !== changeId) throw Object.assign(new Error('These details have changed since. Look again before undoing'), { status: 409 })
  await Work.sequelize!.transaction(async (transaction) => {
    for (const [key, was] of Object.entries(latest.get('before') as Parts)) {
      const [part, a, ...rest] = key.split(':')
      if (part === 'work') await Work.update(was as object, { where: { id: workId }, transaction })
      else if (part === 'credits') {
        await WorkContributor.destroy({ where: { workId }, transaction })
        for (const c of await stillThere(was as Credit[])) await WorkContributor.create({ workId, ...c }, { transaction })
      } else if (part === 'series') {
        const links = was as { seriesId: string; position: string | null }[]
        const have = new Set((await Series.findAll({ where: { id: { [Op.in]: links.map((l) => l.seriesId) } }, attributes: ['id'] })).map((s) => s.get('id')))
        await WorkSeries.destroy({ where: { workId }, transaction })
        for (const l of links) if (have.has(l.seriesId)) await WorkSeries.create({ workId, ...l }, { transaction })
      } else if (part === 'value') {
        const where = { entityType: 'work' as const, entityId: workId, field: a, source: rest.join(':') }
        await MetadataValue.destroy({ where, transaction })
        if (was !== null) await MetadataValue.create({ ...where, value: was }, { transaction })
      } else if (part === 'edition' && was) await Edition.update(was as object, { where: { id: a, workId }, transaction })
      else if (part === 'narrators' && was && (await Edition.count({ where: { id: a, workId }, transaction }))) {
        await EditionContributor.destroy({ where: { editionId: a }, transaction })
        for (const c of await stillThere(was as Credit[])) await EditionContributor.create({ editionId: a, ...c }, { transaction })
      }
    }
    await latest.destroy({ transaction })
  })
  const tags = (latest.get('before') as Parts).tags
  if (tags) await setWorkTags(workId, tags as string[])
  await syncGenres(workId)
}

/** People merged into someone else since are left out. */
async function stillThere(credits: Credit[]) {
  const have = new Set((await Contributor.findAll({ where: { id: { [Op.in]: credits.map((c) => c.contributorId) } }, attributes: ['id'] })).map((c) => c.get('id')))
  return credits.filter((c) => have.has(c.contributorId))
}
