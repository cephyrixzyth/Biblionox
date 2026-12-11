import { DataTypes, type QueryInterface } from 'sequelize'

const userRef = {
  type: DataTypes.UUID,
  allowNull: false,
  references: { model: 'users', key: 'id' },
  onDelete: 'CASCADE',
  onUpdate: 'NO ACTION'
}

// Notifications: each person's in-app list, the places they send copies to (webhook, ntfy,
// Apprise, Discord, Gotify, email), and the phones that get push notifications.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('notifications', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: { ...userRef },
    event: { type: DataTypes.STRING(60), allowNull: false },
    title: { type: DataTypes.STRING(255), allowNull: false },
    body: { type: DataTypes.TEXT, allowNull: true },
    level: { type: DataTypes.STRING(10), allowNull: false },
    link: { type: DataTypes.STRING(500), allowNull: true },
    readAt: { type: DataTypes.DATE(3), allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('notifications', ['userId', 'createdAt'])

  await qi.createTable('notification_channels', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: { ...userRef },
    kind: { type: DataTypes.STRING(20), allowNull: false },
    name: { type: DataTypes.STRING(120), allowNull: false },
    // JSON; URLs, tokens and passwords in it are encrypted.
    config: { type: DataTypes.TEXT, allowNull: false },
    // JSON list of event names; null means every event the person can get.
    events: { type: DataTypes.TEXT, allowNull: true },
    enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    lastSentAt: { type: DataTypes.DATE(3), allowNull: true },
    lastError: { type: DataTypes.TEXT, allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('notification_channels', ['userId'])

  await qi.createTable('push_devices', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: { ...userRef },
    token: { type: DataTypes.STRING(255), allowNull: false },
    platform: { type: DataTypes.STRING(10), allowNull: false },
    name: { type: DataTypes.STRING(120), allowNull: true },
    lastSeenAt: { type: DataTypes.DATE(3), allowNull: false },
    createdAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('push_devices', ['token'], { unique: true, name: 'push_devices_token' })
  await qi.addIndex('push_devices', ['userId'])

  // Which events each person wants in the app and on their phones (JSON); no row means the defaults.
  await qi.createTable('notification_prefs', {
    userId: { ...userRef, primaryKey: true },
    prefs: { type: DataTypes.TEXT, allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('notification_prefs')
  await qi.dropTable('push_devices')
  await qi.dropTable('notification_channels')
  await qi.dropTable('notifications')
}
