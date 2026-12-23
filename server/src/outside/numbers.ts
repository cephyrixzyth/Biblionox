import { Op } from 'sequelize'
import { OutsideId } from '../model/index.js'

export type NumberedKind = 'book' | 'author' | 'download' | 'indexer' | 'profile' | 'library' | 'request' | 'follow'

const chunks = <T>(list: T[], size = 500) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size))

async function known(kind: NumberedKind, ids: string[], into: Map<string, number>) {
  for (const part of chunks(ids)) {
    const rows = (await OutsideId.findAll({ where: { kind, targetId: { [Op.in]: part } }, attributes: ['id', 'targetId'], raw: true })) as unknown as { id: number; targetId: string }[]
    for (const r of rows) into.set(r.targetId, Number(r.id))
  }
}

/** The whole-number id of each row, for apps that can't use the real ids. Given once and kept. */
export async function numbersFor(kind: NumberedKind, ids: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  const unique = [...new Set(ids)]
  await known(kind, unique, out)
  const missing = unique.filter((id) => !out.has(id))
  if (!missing.length) return out
  for (const part of chunks(missing)) {
    try {
      await OutsideId.bulkCreate(part.map((targetId) => ({ kind, targetId })))
    } catch {
      // Another request numbered some of these at the same moment: take them one at a time.
      for (const targetId of part) await OutsideId.findOrCreate({ where: { kind, targetId } }).catch(() => undefined)
    }
  }
  await known(kind, missing, out)
  return out
}

export async function numberFor(kind: NumberedKind, id: string): Promise<number> {
  return (await numbersFor(kind, [id])).get(id)!
}

/** The real id behind a number, or null when the number was never given out for this kind. */
export async function targetOf(kind: NumberedKind, n: unknown): Promise<string | null> {
  const id = Number(n)
  if (!Number.isInteger(id) || id < 1) return null
  const row = await OutsideId.findOne({ where: { id, kind }, attributes: ['targetId'] })
  return (row?.get('targetId') as string | undefined) ?? null
}
