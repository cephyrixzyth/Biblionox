import { Op, UniqueConstraintError, type Sequelize } from 'sequelize'
import { UUID } from '../ids.js'
import { WorkPart, WorkPartRead } from '../model/index.js'

const MOST = 500
const bad = (m: string) => Object.assign(new Error(m), { name: 'BadInput' })
const tidy = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 300) : '')
const fold = (s: string) => s.toLocaleLowerCase()

/** The stories inside a book, in order, and when this person read each. */
export async function partsOf(workId: string, userId: string) {
  const parts = await WorkPart.findAll({ where: { workId }, order: [['position', 'ASC'], ['id', 'ASC']] })
  const reads = parts.length ? await WorkPartRead.findAll({ where: { userId, partId: { [Op.in]: parts.map((p) => p.get('id') as string) } } }) : []
  const when = new Map(reads.map((r) => [r.get('partId') as string, r.get('readAt') as Date]))
  return parts.map((p) => ({ id: p.get('id') as string, title: p.get('title') as string, authors: (p.get('authors') as string | null) ?? null, readAt: when.get(p.get('id') as string) ?? null }))
}

/** Writes the list anew. A story that keeps its title keeps who has read it. */
export async function saveParts(sequelize: Sequelize, workId: string, input: unknown) {
  if (!Array.isArray(input)) throw bad('parts must be a list')
  const wanted = input.map((p) => ({ title: tidy((p as { title?: unknown } | null)?.title), authors: tidy((p as { authors?: unknown } | null)?.authors) || null })).filter((p) => p.title)
  if (wanted.length > MOST) throw bad(`A book can list ${MOST} stories at most`)
  await sequelize.transaction(async (transaction) => {
    const before = await WorkPart.findAll({ where: { workId }, order: [['position', 'ASC']], transaction })
    for (const [position, p] of wanted.entries()) {
      const at = before.findIndex((b) => fold(b.get('title') as string) === fold(p.title))
      if (at >= 0) await before.splice(at, 1)[0].update({ ...p, position }, { transaction })
      else await WorkPart.create({ workId, position, ...p }, { transaction })
    }
    if (before.length) await WorkPart.destroy({ where: { id: { [Op.in]: before.map((b) => b.get('id') as string) } }, transaction })
  })
}

/** The book a story is in, or null. */
export async function workOfPart(partId: string): Promise<string | null> {
  return UUID.test(partId) ? (((await WorkPart.findByPk(partId, { attributes: ['workId'] }))?.get('workId') as string | undefined) ?? null) : null
}

export async function markPart(partId: string, userId: string, read: unknown) {
  if (typeof read !== 'boolean') throw bad('read must be true or false')
  if (!read) return void (await WorkPartRead.destroy({ where: { partId, userId } }))
  if (await WorkPartRead.count({ where: { partId, userId } })) return
  try {
    await WorkPartRead.create({ partId, userId, readAt: new Date() })
  } catch (err) {
    // Two clicks at once: the other one made the row.
    if (!(err instanceof UniqueConstraintError)) throw err
  }
}
