import { DataTypes, type QueryInterface } from 'sequelize'

const id = () => ({ type: DataTypes.UUID, primaryKey: true, allowNull: false })
const user = () => ({ type: DataTypes.UUID, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' })
const at = (allowNull = false) => ({ type: DataTypes.DATE(3), allowNull })

// Keeping podcast apps in step: who unfollowed what and when, places in episodes the server
// hasn't seen yet, the apps that connect, and the accounts elsewhere that people sync with.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  // When a place was saved here, which can be long after it was reached on an app that was offline.
  await qi.addColumn('podcast_progress', 'storedAt', at(true))
  const c = (n: string) => qi.quoteIdentifier(n)
  await qi.sequelize.query(`UPDATE ${c('podcast_progress')} SET ${c('storedAt')} = ${c('updatedAt')}`)
  await qi.addIndex('podcast_progress', ['userId', 'storedAt'], { name: 'podcast_progress_stored' })

  await qi.createTable('podcast_unfollows', {
    id: id(),
    userId: user(),
    feedUrl: { type: DataTypes.TEXT, allowNull: false },
    feedHash: { type: DataTypes.STRING(64), allowNull: false },
    at: at()
  })
  await qi.addIndex('podcast_unfollows', ['userId', 'feedHash'], { unique: true, name: 'podcast_unfollows_feed' })

  await qi.createTable('podcast_waiting_places', {
    id: id(),
    userId: user(),
    podcastId: { type: DataTypes.UUID, allowNull: false },
    episodeHash: { type: DataTypes.STRING(64), allowNull: false },
    action: { type: DataTypes.TEXT, allowNull: false },
    at: at(),
    createdAt: at()
  })
  await qi.addIndex('podcast_waiting_places', ['podcastId', 'userId', 'episodeHash'], { unique: true, name: 'podcast_waiting_places_episode' })
  await qi.addIndex('podcast_waiting_places', ['createdAt'], { name: 'podcast_waiting_places_age' })

  await qi.createTable('podcast_apps', {
    id: id(),
    userId: user(),
    deviceId: { type: DataTypes.STRING(100), allowNull: false },
    caption: { type: DataTypes.STRING(200), allowNull: false },
    type: { type: DataTypes.STRING(20), allowNull: false },
    lastSeenAt: at()
  })
  await qi.addIndex('podcast_apps', ['userId', 'deviceId'], { unique: true, name: 'podcast_apps_device' })

  await qi.createTable('podcast_sync_accounts', {
    id: id(),
    userId: user(),
    kind: { type: DataTypes.STRING(20), allowNull: false },
    server: { type: DataTypes.STRING(500), allowNull: false },
    username: { type: DataTypes.STRING(200), allowNull: false },
    password: { type: DataTypes.TEXT, allowNull: false },
    deviceId: { type: DataTypes.STRING(100), allowNull: false },
    // Where the other side's own clock stood at the last sync, and ours.
    subscriptionsSince: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    episodesSince: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    sentAt: at(true),
    lastSyncedAt: at(true),
    lastError: { type: DataTypes.TEXT, allowNull: true },
    createdAt: at()
  })
  await qi.addIndex('podcast_sync_accounts', ['userId'], { name: 'podcast_sync_accounts_user' })
}

/** Drops it in place: Sequelize's removeColumn rebuilds the table on SQLite and loses its rules for deletes. */
const dropColumn = (qi: QueryInterface, table: string, column: string) => {
  const quote = (name: string) => qi.quoteIdentifier(name)
  return qi.sequelize.query(`ALTER TABLE ${quote(table)} DROP COLUMN ${quote(column)}`)
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  for (const t of ['podcast_sync_accounts', 'podcast_apps', 'podcast_waiting_places', 'podcast_unfollows']) await qi.dropTable(t)
  await qi.removeIndex('podcast_progress', 'podcast_progress_stored')
  await dropColumn(qi, 'podcast_progress', 'storedAt')
}
