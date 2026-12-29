import { DataTypes, type QueryInterface } from 'sequelize'
import { dropColumn } from '../drop-column.js'

const COLUMNS = [
  ['podcasts', 'people'],
  ['podcasts', 'funding'],
  ['podcast_episodes', 'people']
] as const

// Who is in a show or an episode, and where to support the show, as its feed says.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  for (const [table, name] of COLUMNS) await qi.addColumn(table, name, { type: DataTypes.TEXT, allowNull: true })
  // A feed that hasn't changed isn't read again, so ask for each one whole once more.
  await qi.bulkUpdate('podcasts', { etag: null, lastModified: null }, {})
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  for (const [table, name] of COLUMNS) await dropColumn(qi, table, name)
}
