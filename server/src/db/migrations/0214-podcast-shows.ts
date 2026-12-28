import { DataTypes, type QueryInterface } from 'sequelize'
import { dropColumn } from '../drop-column.js'

// Each follower's folder, priority and episode order for a show. For the show itself: which new
// episodes to leave out, and for a private feed whose it is and how to sign in to it.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addColumn('podcast_subscriptions', 'folder', { type: DataTypes.STRING(80), allowNull: true })
  for (const name of ['priority', 'oldestFirst']) await qi.addColumn('podcast_subscriptions', name, { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false })
  await qi.addColumn('podcasts', 'rules', { type: DataTypes.TEXT, allowNull: true })
  await qi.addColumn('podcasts', 'ownerId', { type: DataTypes.UUID, allowNull: true })
  await qi.addColumn('podcasts', 'login', { type: DataTypes.TEXT, allowNull: true })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  for (const name of ['folder', 'priority', 'oldestFirst']) await dropColumn(qi, 'podcast_subscriptions', name)
  for (const name of ['rules', 'ownerId', 'login']) await dropColumn(qi, 'podcasts', name)
}
