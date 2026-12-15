import { XMLBuilder, XMLParser, XMLValidator } from 'fast-xml-parser'
import { Op, col, fn, where } from 'sequelize'
import { visibleWorks, type Access } from '../auth/access.js'
import { ComicListSource, Series, Work, WorkSeries } from '../model/index.js'

const options = { ignoreAttributes: false, parseAttributeValue: false, parseTagValue: false }
const normalize = (value: string) => value.trim().toLowerCase()
const key = (series: string, number: string) => JSON.stringify([normalize(series), normalize(number)])

interface CblBook {
  '@_Series'?: string
  '@_Number'?: string
  '@_Volume'?: string
  '@_Year'?: string
  Database?: unknown
}

function validateCbl(xml: unknown): asserts xml is string {
  if (typeof xml !== 'string' || !xml.length || Buffer.byteLength(xml) > 500_000 || /<!DOCTYPE|<!ENTITY/i.test(xml) ||
    XMLValidator.validate(xml) !== true) {
    throw new Error('Choose a valid Comic Book List XML file')
  }
}

export async function previewCbl(xml: unknown, access: Access) {
  validateCbl(xml)
  const root = (new XMLParser(options).parse(xml) as { ReadingList?: { Name?: string; Books?: { Book?: CblBook | CblBook[] } } }).ReadingList
  const name = typeof root?.Name === 'string' ? root.Name.trim() : ''
  const books = root?.Books?.Book
  const items = Array.isArray(books) ? books : books ? [books] : []
  if (!name || name.length > 500 || !items.length || items.length > 500) throw new Error('A reading list needs a name and 1 to 500 issues')
  const entries = items.map((book) => ({
    series: String(book?.['@_Series'] ?? '').trim(),
    number: String(book?.['@_Number'] ?? '').trim(),
    volume: book?.['@_Volume'] ?? null,
    year: book?.['@_Year'] ?? null,
    database: book?.Database ?? null
  }))
  const names = [...new Set(entries.map((entry) => normalize(entry.series)).filter(Boolean))]
  const candidates = new Map<string, { workId: string; title: string }[]>()
  if (names.length) {
    const links = await WorkSeries.findAll({
      include: [
        { model: Series, as: 'series', required: true, where: { [Op.and]: [{ kind: 'series' }, where(fn('lower', col('series.name')), { [Op.in]: names })] } },
        { model: Work, as: 'work', required: true, where: visibleWorks(access, 'work') }
      ],
      order: [['workId', 'ASC']]
    })
    for (const link of links) {
      const series = link.get('series') as Series
      const work = link.get('work') as Work
      const issue = link.get('position') as string | null
      if (!issue) continue
      const match = key(series.get('name') as string, issue)
      const hits = candidates.get(match) ?? []
      hits.push({ workId: work.get('id') as string, title: work.get('title') as string })
      candidates.set(match, hits)
    }
  }
  return { name, entries: entries.map((entry) => ({ ...entry, candidates: candidates.get(key(entry.series, entry.number)) ?? [] })) }
}

export async function importCbl(xml: unknown, selections: unknown, access: Access) {
  if (typeof xml !== 'string') throw new Error('Choose a valid Comic Book List XML file')
  const preview = await previewCbl(xml, access)
  if (!Array.isArray(selections) || selections.length !== preview.entries.length) throw new Error('Send one issue selection per reading-list row')
  const workIds: string[] = []
  for (const [index, value] of selections.entries()) {
    if (value === null) continue
    if (typeof value !== 'string' || !preview.entries[index].candidates.some((candidate) => candidate.workId === value)) {
      throw new Error('An issue selection is no longer available. Preview the list again.')
    }
    if (!workIds.includes(value)) workIds.push(value)
  }
  if (!workIds.length) throw new Error('Select at least one issue to import')
  return Series.sequelize!.transaction(async (transaction) => {
    const [arc, created] = await Series.findOrCreate({ where: { name: preview.name, kind: 'arc' }, transaction })
    const id = arc.get('id') as string
    if (!created) {
      const rows = await WorkSeries.findAll({ where: { seriesId: id }, transaction })
      const existing = rows.sort((a, b) => Number(a.get('position')) - Number(b.get('position'))).map((row) => row.get('workId'))
      if (JSON.stringify(existing) !== JSON.stringify(workIds)) throw new Error('A different reading order already uses this story arc name')
    } else {
      await WorkSeries.bulkCreate(workIds.map((workId, index) => ({ workId, seriesId: id, position: String(index + 1) })), { transaction })
    }
    const [source] = await ComicListSource.findOrCreate({ where: { arcId: id, userId: access.userId }, defaults: { xml }, transaction })
    if (source.get('xml') !== xml) throw new Error('This arc already has a different source list for this account')
    return { id, created }
  })
}

export async function exportCbl(arcId: string, access: Access): Promise<string | null> {
  const arc = await Series.findOne({ where: { id: arcId, kind: 'arc' } })
  if (!arc) return null
  const rows = await WorkSeries.findAll({
    where: { seriesId: arcId },
    include: [{ model: Work, as: 'work', required: true, where: visibleWorks(access, 'work') }]
  })
  if (!rows.length && !access.unrestricted && (await WorkSeries.count({ where: { seriesId: arcId } }))) return null
  rows.sort((a, b) => Number(a.get('position')) - Number(b.get('position')))
  const ids = rows.map((row) => row.get('workId') as string)
  const links = ids.length ? await WorkSeries.findAll({
    where: { workId: { [Op.in]: ids } },
    include: [{ model: Series, as: 'series', required: true, where: { kind: 'series' } }],
    order: [['seriesId', 'ASC']]
  }) : []
  const byWork = new Map<string, WorkSeries>()
  for (const link of links) {
    const id = link.get('workId') as string
    if (link.get('position') && !byWork.has(id)) byWork.set(id, link)
  }
  const issues = ids.map((id) => {
    const link = byWork.get(id)
    if (!link) throw new Error('Add a series and issue number to each issue before exporting this arc')
    return {
      '@_Series': (link.get('series') as Series).get('name'),
      '@_Number': link.get('position')
    }
  })
  return '<?xml version="1.0" encoding="utf-8"?>\n' + new XMLBuilder({ ignoreAttributes: false, format: true })
    .build({ ReadingList: { Name: arc.get('name'), Books: { Book: issues } } })
}
