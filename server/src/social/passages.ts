import { Op } from 'sequelize'
import { canSeeWork, holdingAllowed, type Access } from '../auth/access.js'
import { Annotation, Edition, Holding, WorkUserState } from '../model/index.js'
import { sharers } from './people.js'

const notFound = () => Object.assign(new Error('Not found'), { name: 'NotFound' })
const MOST = 200
const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/**
 * The passages other people marked in this copy of a book, most marked first. Only the words of the
 * book and who marked them: notes stay with their writer. Places are written for one copy's file, so
 * another copy's marks aren't mixed in.
 */
export async function passages(access: Access, holdingId: string) {
  const holding = await Holding.findByPk(holdingId, { include: [{ model: Edition, as: 'edition', attributes: ['workId'] }] })
  const workId = (holding?.get('edition') as Edition | undefined)?.get('workId') as string | undefined
  if (!holding || !workId || !holdingAllowed(access, holding.get('libraryId') as string | null) || !(await canSeeWork(access, workId))) throw notFound()
  const people = await sharers(true)
  people.delete(access.userId)
  const hidden = await WorkUserState.findAll({ attributes: ['userId'], where: { workId, private: true } })
  for (const h of hidden) people.delete(h.get('userId') as string)
  if (!people.size) return []
  const rows = await Annotation.findAll({
    attributes: ['userId', 'text', 'locator'],
    where: { holdingId, kind: 'highlight', deletedAt: null, userId: { [Op.in]: [...people.keys()] } },
    order: [['createdAt', 'ASC']],
    limit: 5000
  })
  const found = new Map<string, { locator: string; text: string; people: Set<string> }>()
  for (const r of rows) {
    const text = ((r.get('text') as string | null) ?? '').trim()
    const locator = r.get('locator') as string | null
    const key = plain(text)
    if (!key || !locator) continue
    const one = found.get(key) ?? { locator, text: text.slice(0, 1000), people: new Set<string>() }
    one.people.add(people.get(r.get('userId') as string)!)
    found.set(key, one)
  }
  return [...found.values()]
    .sort((a, b) => b.people.size - a.people.size)
    .slice(0, MOST)
    .map((p) => ({ ...p, people: [...p.people].sort((a, b) => a.localeCompare(b)) }))
}
