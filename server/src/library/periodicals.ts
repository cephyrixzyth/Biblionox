import { existsSync, lstatSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { Op, type Sequelize } from 'sequelize'
import { visibleWorkSql, type Access } from '../auth/access.js'
import { Edition, File, Holding, Series, Work, WorkSeries } from '../model/index.js'
import { PeriodicalIssue } from '../model/periodicals.js'
import { addWork, type WorkInput } from './catalog.js'

interface IssueMetadata {
  publication: string
  title: string
  issueDate: string
  volume: string | null
  issueLabel: string | null
}

function field(value: unknown, name: string, limit: number) {
  if (value == null) return null
  if (typeof value !== 'string' || value.trim().length > limit) throw new Error(`Invalid periodical ${name}`)
  return value.trim() || null
}

/** A date-first file under a publication folder, optionally refined by a per-file sidecar. */
export function readPeriodical(root: string, file: string): IssueMetadata {
  const relative = path.relative(root, file).split(path.sep)
  const stem = path.basename(file, path.extname(file))
  const sidecar = path.join(path.dirname(file), `${stem}.issue.json`)
  let overrides: Record<string, unknown> = {}
  if (existsSync(sidecar)) {
    if (statSync(sidecar).size > 16_384) throw new Error('Periodical sidecar is larger than 16 KB')
    const parsed: unknown = JSON.parse(readFileSync(sidecar, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Periodical sidecar must be a JSON object')
    overrides = parsed as Record<string, unknown>
  }
  const publication = field(overrides.publication ?? (relative.length > 1 ? relative[0] : null), 'publication name', 200)
  if (!publication) throw new Error('Put each periodical issue in a publication folder or set publication in its issue sidecar')
  const datePrefix = /^(\d{4}-\d{2}-\d{2})(?=$|[\s_-])/.exec(stem)
  const issueDate = field(overrides.issueDate ?? datePrefix?.[1], 'publication date', 10)
  const parsedDate = issueDate && /^\d{4}-\d{2}-\d{2}$/.test(issueDate) ? new Date(`${issueDate}T00:00:00Z`) : null
  if (!issueDate || !parsedDate || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== issueDate) {
    throw new Error('Use a valid publication date in YYYY-MM-DD form')
  }
  const label = stem.slice(datePrefix?.[0].length ?? 0).trim().replace(/^[-_]\s*/, '')
  const volumeTag = /\bVol(?:ume)?\.?\s+([\d.]+)/i
  const issueTag = /(?:\bIssue\s+|#)\s*([\w.-]+)/i
  const volume = field(overrides.volume ?? volumeTag.exec(label)?.[1], 'volume', 50)
  const issueLabel = field(overrides.issueLabel ?? issueTag.exec(label)?.[1], 'issue label', 100)
  const remainder = label.replace(volumeTag, '').replace(issueTag, '').replace(/^\s*[-_]\s*|\s*[-_]\s*$/g, '').trim()
  const title = field(overrides.title, 'title', 500) ?? (remainder || `${publication} — ${issueLabel ? `Issue ${issueLabel}` : issueDate}`)
  if (title.length > 500) throw new Error('Periodical title is too long')
  return { publication, issueDate, title, volume, issueLabel }
}

/** Keep the work on normal reading and search paths, with a separate dated issue record. */
export async function addPeriodicalIssue(sequelize: Sequelize, input: WorkInput, issue: IssueMetadata) {
  return sequelize.transaction(async (transaction) => {
    const work = await addWork(sequelize, { ...input, title: issue.title, series: [] }, transaction)
    const [series] = await Series.findOrCreate({ where: { name: issue.publication, kind: 'periodical' }, transaction })
    const workId = work.get('id') as string
    const seriesId = series.get('id') as string
    await WorkSeries.create({ workId, seriesId, position: issue.issueLabel?.slice(0, 20) ?? null }, { transaction })
    await PeriodicalIssue.create({ workId, seriesId, issueDate: issue.issueDate, volume: issue.volume, issueLabel: issue.issueLabel }, { transaction })
    return workId
  })
}

/** Whether a file's place still names the issue a copy was added as: same publication, same date. */
export async function sameIssue(root: string, file: string, holdingId: string): Promise<boolean> {
  try {
    const now = readPeriodical(root, file)
    const holding = await Holding.findByPk(holdingId, { attributes: ['id'], include: [{ model: Edition, as: 'edition', attributes: ['workId'] }] })
    const row = holding && (await PeriodicalIssue.findByPk((holding.get('edition') as Edition).get('workId') as string, { include: [{ model: Series, as: 'series', attributes: ['name'] }] }))
    return !!row && row.get('issueDate') === now.issueDate && (row.get('series') as Series).get('name') === now.publication
  } catch {
    return false
  }
}

export async function findPeriodicalCover(workId: string, libraryId: string): Promise<string | null> {
  if (!(await PeriodicalIssue.findByPk(workId, { attributes: ['workId'] }))) return null
  const files = await File.findAll({
    attributes: ['path'],
    include: [{
      model: Holding, as: 'holding', required: true, attributes: [], where: { libraryId },
      include: [{ model: Edition, as: 'edition', required: true, attributes: [], where: { workId } }]
    }],
    order: [['id', 'ASC']]
  })
  for (const file of files) {
    const fullPath = file.get('path') as string
    const stem = path.basename(fullPath, path.extname(fullPath))
    for (const extension of ['jpg', 'jpeg', 'png', 'webp']) {
      const candidate = path.join(path.dirname(fullPath), `${stem}.${extension}`)
      const info = lstatSync(candidate, { throwIfNoEntry: false })
      if (info?.isFile() && info.size <= 8 * 1024 * 1024) return candidate
    }
  }
  return null
}

export async function listPeriodicalIssues(access: Access, libraryId: string, { q, seriesId, offset, limit }: { q: string; seriesId?: string; offset: number; limit: number }) {
  const db = PeriodicalIssue.sequelize!
  const c = (id: string) => db.getQueryInterface().quoteIdentifier(id)
  const visible = visibleWorkSql(access, `w.${c('id')}`, `w.${c('ageRating')}`)
  const scopedWork = (workId: string) =>
    `EXISTS (SELECT 1 FROM ${c('works')} w JOIN ${c('editions')} e ON e.${c('workId')} = w.${c('id')} ` +
    `JOIN ${c('holdings')} h ON h.${c('editionId')} = e.${c('id')} WHERE w.${c('id')} = ${workId} ` +
    `AND h.${c('libraryId')} = ${db.escape(libraryId)}${visible ? ` AND ${visible}` : ''})`
  const seriesScope = `EXISTS (SELECT 1 FROM ${c('periodical_issues')} i WHERE i.${c('seriesId')} = ${c('Series')}.${c('id')} AND ${scopedWork(`i.${c('workId')}`)})`
  const keyword = q.toLowerCase()
  const conditions = [db.literal(scopedWork(`${c('PeriodicalIssue')}.${c('workId')}`))]
  if (keyword) {
    const like = db.escape(`%${keyword}%`)
    conditions.push(db.literal(`(LOWER(${c('work')}.${c('title')}) LIKE ${like} OR LOWER(${c('series')}.${c('name')}) LIKE ${like})`))
  }
  const [publications, found] = await Promise.all([
    Series.findAll({ attributes: ['id', 'name'], where: { [Op.and]: [{ kind: 'periodical' }, db.literal(seriesScope)] }, order: [['name', 'ASC'], ['id', 'ASC']] }),
    PeriodicalIssue.findAndCountAll({
      where: { ...(seriesId ? { seriesId } : {}), [Op.and]: conditions },
      include: [
        { model: Work, as: 'work', attributes: ['title'], required: true },
        { model: Series, as: 'series', attributes: ['name'], required: true }
      ],
      order: [['issueDate', 'DESC'], ['workId', 'ASC']],
      limit,
      offset
    })
  ])
  return {
    publications: publications.map((p) => ({ id: p.get('id') as string, title: p.get('name') as string })),
    total: found.count,
    issues: found.rows.map((row) => ({
      id: row.get('workId') as string,
      title: (row.get('work') as Work).get('title') as string,
      publication: (row.get('series') as Series).get('name') as string,
      seriesId: row.get('seriesId') as string,
      issueDate: row.get('issueDate') as string,
      volume: (row.get('volume') as string | null) ?? null,
      issueLabel: (row.get('issueLabel') as string | null) ?? null
    }))
  }
}
