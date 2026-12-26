import type { Transaction } from 'sequelize'
import { MetadataValue, WorkGenre } from '../model/index.js'
import { providerOrder } from './providers.js'
import { normalTag } from './tags.js'

/**
 * Brings a book's genre rows, which the library filters go by, up to date with the genres it
 * shows: the person's own, else the first provider's in priority order, else the file's.
 */
export async function syncGenres(workId: string, transaction?: Transaction) {
  const rows = await MetadataValue.findAll({ where: { entityType: 'work', entityId: workId, field: 'genres' }, transaction })
  const bySource = new Map(rows.map((r) => [r.get('source') as string, r.get('value')]))
  const order = ['user', ...providerOrder().map((p) => `provider:${p}`), ...[...bySource.keys()].filter((s) => s.startsWith('provider:')), 'file']
  const source = order.find((s) => bySource.has(s))
  const value = source ? bySource.get(source) : []
  const names = new Map<string, string>()
  for (const item of Array.isArray(value) ? value : []) {
    const name = String(item).trim().replace(/\s+/g, ' ').slice(0, 120)
    if (name && !names.has(normalTag(name))) names.set(normalTag(name), name)
  }
  await WorkGenre.destroy({ where: { workId }, transaction })
  const createdAt = new Date()
  if (names.size) await WorkGenre.bulkCreate([...names].map(([genre, name]) => ({ workId, genre, name, createdAt })), { transaction })
}
