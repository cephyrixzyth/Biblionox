import { DataTypes, Model, type Sequelize } from 'sequelize'
import { jsonColumn, uuidKey } from './columns.js'

/* eslint-disable @typescript-eslint/no-explicit-any */
export class Notification extends Model<any, any> {}
export class NotificationChannel extends Model<any, any> {}
export class PushDevice extends Model<any, any> {}
export class NotificationPrefs extends Model<any, any> {}
/* eslint-enable @typescript-eslint/no-explicit-any */

export const CHANNEL_KINDS = ['webhook', 'ntfy', 'apprise', 'discord', 'gotify', 'email'] as const
export type ChannelKind = (typeof CHANNEL_KINDS)[number]
export const NOTIFY_LEVELS = ['info', 'warning', 'error'] as const

/** Called from initModels. */
export function initNotifyModels(sequelize: Sequelize) {
  Notification.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      event: { type: DataTypes.STRING(60), allowNull: false },
      title: { type: DataTypes.STRING(255), allowNull: false },
      body: DataTypes.TEXT,
      level: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'info', validate: { isIn: [NOTIFY_LEVELS as unknown as string[]] } },
      link: DataTypes.STRING(500),
      readAt: DataTypes.DATE(3),
      createdAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'notifications', updatedAt: false }
  )
  NotificationChannel.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      kind: { type: DataTypes.STRING(20), allowNull: false, validate: { isIn: [CHANNEL_KINDS as unknown as string[]] } },
      name: { type: DataTypes.STRING(120), allowNull: false },
      config: { ...jsonColumn('config', {}), allowNull: false },
      events: jsonColumn('events', null),
      enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      lastSentAt: DataTypes.DATE(3),
      lastError: DataTypes.TEXT,
      createdAt: DataTypes.DATE(3),
      updatedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'notification_channels' }
  )
  PushDevice.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      token: { type: DataTypes.STRING(255), allowNull: false },
      platform: { type: DataTypes.STRING(10), allowNull: false },
      name: DataTypes.STRING(120),
      lastSeenAt: { type: DataTypes.DATE(3), allowNull: false },
      createdAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'push_devices', updatedAt: false }
  )
  NotificationPrefs.init(
    {
      userId: { type: DataTypes.UUID, primaryKey: true },
      prefs: { ...jsonColumn('prefs', {}), allowNull: false },
      updatedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'notification_prefs', createdAt: false }
  )
}
