import { randomUUID } from 'node:crypto'
import { DataTypes, type QueryInterface } from 'sequelize'

// Each book's genres as shown, one row per genre, so the library can be filtered by them. They are
// worked out from the stored details (the person's own, else a provider's, else the file's) and
// filled in here for the books already in the library.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('work_genres', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    workId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'works', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'NO ACTION'
    },
    // Lower case, for matching.
    genre: { type: DataTypes.STRING(120), allowNull: false },
    name: { type: DataTypes.STRING(120), allowNull: false },
    createdAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('work_genres', ['workId'])
  await qi.addIndex('work_genres', ['genre'])

  const sequelize = qi.sequelize
  const c = (n: string) => qi.quoteIdentifier(n)
  const [rows] = await sequelize.query(
    `SELECT m.${c('entityId')} AS ${c('workId')}, m.${c('source')} AS ${c('source')}, m.${c('value')} AS ${c('value')} FROM ${c('metadata_values')} m ` +
      `JOIN ${c('works')} w ON w.${c('id')} = m.${c('entityId')} WHERE m.${c('entityType')} = 'work' AND m.${c('field')} = 'genres'`
  )
  const providers = (process.env.METADATA_PROVIDERS ?? 'builtin.open-library,builtin.google-books').split(',').map((s) => `provider:${s.trim()}`)
  const rank = (source: string) => (source === 'user' ? -1 : source === 'file' ? providers.length + 1 : providers.includes(source) ? providers.indexOf(source) : providers.length)
  const best = new Map<string, { source: string; value: unknown }>()
  for (const row of rows as { workId: string; source: string; value: unknown }[]) {
    const have = best.get(row.workId)
    if (!have || rank(row.source) < rank(have.source)) best.set(row.workId, row)
  }
  const out: Record<string, unknown>[] = []
  const now = new Date()
  for (const [workId, { value }] of best) {
    let list: unknown = value
    if (typeof value === 'string') {
      try {
        list = JSON.parse(value)
      } catch {
        continue
      }
    }
    if (!Array.isArray(list)) continue
    const seen = new Set<string>()
    for (const item of list) {
      const name = String(item).trim().replace(/\s+/g, ' ').slice(0, 120)
      const genre = name.toLowerCase().slice(0, 120)
      if (!genre || seen.has(genre)) continue
      seen.add(genre)
      out.push({ id: randomUUID(), workId, genre, name, createdAt: now })
    }
  }
  for (let i = 0; i < out.length; i += 200) await qi.bulkInsert('work_genres', out.slice(i, i + 200))
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('work_genres')
}
