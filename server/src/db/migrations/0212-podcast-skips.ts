import { DataTypes, type QueryInterface } from 'sequelize'
import { dropColumn } from '../drop-column.js'

// Seconds each follower of a show skips at the start and end of its episodes.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  for (const name of ['skipStart', 'skipEnd']) await qi.addColumn('podcast_subscriptions', name, { type: DataTypes.INTEGER, allowNull: true })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  for (const name of ['skipStart', 'skipEnd']) await dropColumn(qi, 'podcast_subscriptions', name)
}
