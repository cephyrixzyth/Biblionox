import { Op } from 'sequelize'
import { Annotation, AnnotationTopic } from '../model/index.js'

export const MAX_TOPICS = 20
const MAX_NAME = 60

export const topicKey = (name: string) =>
  name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .slice(0, MAX_NAME)

/** Checks the topics sent for a highlight: trimmed, without a leading "#", each one once. */
export function cleanTopics(input: unknown): string[] {
  const bad = (message: string) => Object.assign(new Error(message), { name: 'BadInput' })
  if (!Array.isArray(input) || input.some((t) => typeof t !== 'string')) throw bad('topics must be a list of words')
  const out = new Map<string, string>()
  for (const raw of input as string[]) {
    // Commas separate topics where they are typed and exported, so a name holds none.
    const name = Array.from(raw.replace(/[\s,]+/g, ' ').trim().replace(/^#+\s*/, '')).slice(0, MAX_NAME).join('').trim()
    if (name && !out.has(topicKey(name))) out.set(topicKey(name), name)
  }
  if (out.size > MAX_TOPICS) throw bad(`Up to ${MAX_TOPICS} topics on one highlight`)
  return [...out.values()]
}

/** The topics of each of these annotations, in name order. */
export async function topicsOf(userId: string, annotationIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>()
  for (let i = 0; i < annotationIds.length; i += 500) {
    const rows = await AnnotationTopic.findAll({ where: { userId, annotationId: { [Op.in]: annotationIds.slice(i, i + 500) } }, order: [['norm', 'ASC']] })
    for (const r of rows) {
      const id = r.get('annotationId') as string
      out.set(id, [...(out.get(id) ?? []), r.get('name') as string])
    }
  }
  return out
}

/** Replaces the topics of one of this person's annotations. Null when it isn't theirs. */
export async function setTopics(userId: string, annotationId: string, topics: string[]): Promise<string[] | null> {
  const row = await Annotation.findOne({ where: { id: annotationId, userId, deletedAt: null }, attributes: ['id'] })
  if (!row) return null
  // A topic typed differently joins the one already there, under the name it has.
  const known = new Map<string, string>()
  if (topics.length) {
    for (const r of await AnnotationTopic.findAll({ where: { userId, norm: { [Op.in]: topics.map(topicKey) } } })) known.set(r.get('norm') as string, r.get('name') as string)
  }
  await AnnotationTopic.sequelize!.transaction(async (transaction) => {
    await AnnotationTopic.destroy({ where: { annotationId }, transaction })
    await AnnotationTopic.bulkCreate(
      topics.map((name) => ({ annotationId, userId, name: known.get(topicKey(name)) ?? name, norm: topicKey(name) })),
      { transaction }
    )
  })
  return (await topicsOf(userId, [annotationId])).get(annotationId) ?? []
}

/** Every topic this person uses, with how many of their highlights carry it. */
export async function listTopics(userId: string): Promise<{ name: string; count: number }[]> {
  const rows = await AnnotationTopic.findAll({ where: { userId }, attributes: ['annotationId', 'name', 'norm'], raw: true })
  const all = rows as unknown as { annotationId: string; name: string; norm: string }[]
  const gone = new Set((await Annotation.findAll({ where: { userId, deletedAt: { [Op.ne]: null } }, attributes: ['id'] })).map((a) => a.get('id') as string))
  const out = new Map<string, { name: string; count: number }>()
  for (const r of all) {
    if (gone.has(r.annotationId)) continue
    const t = out.get(r.norm) ?? { name: r.name, count: 0 }
    t.count++
    out.set(r.norm, t)
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name))
}
