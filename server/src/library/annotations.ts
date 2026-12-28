import { randomUUID } from 'node:crypto'
import { Op, fn, col, where as sqlWhere } from 'sequelize'
import { Annotation, AnnotationTopic, type AnnotationKind } from '../model/annotations.js'
import { topicKey } from './topics.js'
import { Contributor, Work, WorkContributor } from '../model/index.js'

export interface AnnotationInput {
  userId: string
  source: string
  /** Stable id within the source. Omit for rows made in the app; the row id is used. */
  externalKey?: string
  kind: AnnotationKind
  workId?: string | null
  holdingId?: string | null
  text?: string | null
  note?: string | null
  locator?: string | null
  /** Page geometry as JSON: see cleanAnnotationData. */
  data?: string | null
  chapter?: string | null
  color?: string | null
  bookTitle?: string | null
  bookAuthor?: string | null
  createdAt?: Date
}

const FIELDS = ['kind', 'workId', 'holdingId', 'text', 'note', 'locator', 'data', 'chapter', 'color', 'bookTitle', 'bookAuthor'] as const

/**
 * Creates the annotation, or updates the one with the same user, source and key. Saving again
 * brings back an annotation that was deleted.
 */
export async function upsertAnnotation(input: AnnotationInput): Promise<{ annotation: Annotation; created: boolean }> {
  if (input.externalKey) {
    const existing = await Annotation.findOne({ where: { userId: input.userId, source: input.source, externalKey: input.externalKey } })
    if (existing) {
      for (const f of FIELDS) if (input[f] !== undefined) existing.set(f, input[f])
      existing.set('deletedAt', null)
      await existing.save()
      return { annotation: existing, created: false }
    }
  }
  const id = randomUUID()
  const values: Record<string, unknown> = { id, userId: input.userId, source: input.source, externalKey: input.externalKey ?? id }
  for (const f of FIELDS) if (input[f] !== undefined) values[f] = input[f]
  if (input.createdAt) values.createdAt = input.createdAt
  return { annotation: await Annotation.create(values), created: true }
}

export async function softDeleteAnnotation(id: string, userId?: string): Promise<boolean> {
  const row = await Annotation.findOne({ where: { id, ...(userId ? { userId } : {}), deletedAt: null } })
  if (!row) return false
  row.set('deletedAt', new Date())
  await row.save()
  return true
}

/** Everything that changed after a moment, deletions included: what a device needs to catch up. */
export async function annotationsChangedSince(userId: string, since: Date) {
  return Annotation.findAll({ where: { userId, updatedAt: { [Op.gt]: since } }, order: [['updatedAt', 'ASC']] })
}

export interface AnnotationFilter {
  ids?: string[]
  workId?: string
  /** Only highlights with this topic; an empty string means any topic. */
  topic?: string
  source?: string
  q?: string
  limit?: number
  offset?: number
}

export async function listAnnotations(userId: string, filter: AnnotationFilter = {}) {
  const whereClause: Record<string | symbol, unknown> = { userId, deletedAt: null }
  if (filter.ids) whereClause.id = { [Op.in]: filter.ids }
  if (filter.topic !== undefined) {
    const tagged = await AnnotationTopic.findAll({ where: { userId, ...(filter.topic ? { norm: topicKey(filter.topic) } : {}) }, attributes: ['annotationId'] })
    const ids = [...new Set(tagged.map((t) => t.get('annotationId') as string))]
    whereClause[Op.and] = [{ id: { [Op.in]: ids } }]
  }
  if (filter.workId) whereClause.workId = filter.workId
  if (filter.source) whereClause.source = filter.source
  if (filter.q) {
    const like = `%${filter.q.toLowerCase()}%`
    whereClause[Op.or] = [
      sqlWhere(fn('lower', col('text')), { [Op.like]: like }),
      sqlWhere(fn('lower', col('note')), { [Op.like]: like }),
      sqlWhere(fn('lower', col('bookTitle')), { [Op.like]: like })
    ]
  }
  return Annotation.findAll({
    where: whereClause,
    order: [['createdAt', 'DESC']],
    limit: Math.min(filter.limit ?? 500, 5000),
    offset: filter.offset ?? 0
  })
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[:(].*$/, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

/**
 * Finds the work a device or file means by "title" and "author". Titles are compared without
 * case, accents, punctuation or a subtitle; the author breaks ties.
 */
export async function findWorkByTitle(title: string, author?: string | null): Promise<string | null> {
  const key = norm(title)
  if (!key) return null
  const first = key.split(' ')[0]
  const rows = await Work.findAll({
    where: sqlWhere(fn('lower', col('title')), { [Op.like]: `%${first}%` }),
    include: [{ model: WorkContributor, as: 'credits', include: [{ model: Contributor, as: 'contributor' }] }],
    limit: 200
  })
  const hits = rows.filter((w) => norm(w.get('title') as string) === key)
  if (hits.length <= 1) return (hits[0]?.get('id') as string) ?? null
  if (author) {
    const a = norm(author)
    const byAuthor = hits.find((w) =>
      ((w.get('credits') as WorkContributor[]) ?? []).some((c) => {
        const name = norm((c.get('contributor') as Contributor).get('name') as string)
        return name === a || a.includes(name) || name.includes(a)
      })
    )
    if (byAuthor) return byAuthor.get('id') as string
  }
  return hits[0].get('id') as string
}

/** withData adds the page geometry, which can be large: lists of many books leave it out. */
export function annotationJson(a: Annotation, withData = false) {
  const raw = withData ? (a.get('data') as string | null) : null
  let data: unknown = null
  try {
    data = raw ? JSON.parse(raw) : null
  } catch {
    // An unreadable value is treated as none.
  }
  return {
    ...(withData ? { data } : {}),
    id: a.get('id'),
    workId: a.get('workId'),
    holdingId: a.get('holdingId'),
    kind: a.get('kind'),
    text: a.get('text'),
    note: a.get('note'),
    locator: a.get('locator'),
    chapter: a.get('chapter'),
    color: a.get('color'),
    source: a.get('source'),
    bookTitle: a.get('bookTitle'),
    bookAuthor: a.get('bookAuthor'),
    createdAt: a.get('createdAt'),
    updatedAt: a.get('updatedAt')
  }
}
