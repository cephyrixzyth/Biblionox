import { DataTypes, Model, type Sequelize } from 'sequelize'

/* eslint-disable @typescript-eslint/no-explicit-any */
export class Device extends Model<any, any> {}
export class DocumentHash extends Model<any, any> {}
export class KosyncProgress extends Model<any, any> {}
export class KoboReadingState extends Model<any, any> {}
export class KoboSyncedBook extends Model<any, any> {}
/* eslint-enable @typescript-eslint/no-explicit-any */

export const DEVICE_KINDS = ['kosync', 'kobo', 'opds', 'email'] as const
export type DeviceKind = (typeof DEVICE_KINDS)[number]

const uuid = { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 }
const stamps = { createdAt: DataTypes.DATE(3), updatedAt: DataTypes.DATE(3) }

/** Models for device sync (KOReader, Kobo, OPDS, send to device). Called from initModels. */
export function initSyncModels(sequelize: Sequelize) {
  Device.init(
    {
      id: uuid,
      userId: { type: DataTypes.UUID, allowNull: false },
      kind: { type: DataTypes.STRING(20), allowNull: false, validate: { isIn: [DEVICE_KINDS as unknown as string[]] } },
      name: { type: DataTypes.STRING(120), allowNull: false },
      tokenHash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
      secretHash: DataTypes.STRING(64),
      settings: {
        type: DataTypes.TEXT,
        get(this: Model) {
          const raw = this.getDataValue('settings') as string | null
          return raw ? JSON.parse(raw) : {}
        },
        set(this: Model, value: unknown) {
          this.setDataValue('settings', value == null ? null : JSON.stringify(value))
        }
      },
      lastSeenAt: DataTypes.DATE(3),
      ...stamps
    },
    { sequelize, tableName: 'devices' }
  )

  DocumentHash.init(
    {
      fileId: { type: DataTypes.UUID, primaryKey: true },
      partialMd5: { type: DataTypes.STRING(32), allowNull: false },
      nameMd5: { type: DataTypes.STRING(32), allowNull: false },
      size: DataTypes.BIGINT,
      mtime: DataTypes.DATE,
      ...stamps
    },
    { sequelize, tableName: 'document_hashes' }
  )

  KosyncProgress.init(
    {
      id: uuid,
      userId: { type: DataTypes.UUID, allowNull: false },
      document: { type: DataTypes.STRING(255), allowNull: false },
      progress: { type: DataTypes.TEXT, allowNull: false },
      percentage: { type: DataTypes.DOUBLE, allowNull: false },
      device: { type: DataTypes.STRING(255), allowNull: false },
      deviceId: DataTypes.STRING(255),
      metadata: DataTypes.TEXT,
      timestamp: { type: DataTypes.BIGINT, allowNull: false },
      holdingId: DataTypes.UUID,
      // The shared progress entry this device's last save made, so a newer one is known to come from another reader.
      eventId: DataTypes.UUID,
      ...stamps
    },
    { sequelize, tableName: 'kosync_progress' }
  )

  KoboReadingState.init(
    {
      id: uuid,
      userId: { type: DataTypes.UUID, allowNull: false },
      holdingId: { type: DataTypes.UUID, allowNull: false },
      status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'ReadyToRead' },
      timesStartedReading: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      lastTimeStartedReading: DataTypes.DATE(3),
      progressPercent: DataTypes.DOUBLE,
      contentSourceProgressPercent: DataTypes.DOUBLE,
      locationValue: DataTypes.TEXT,
      locationType: DataTypes.STRING(40),
      locationSource: DataTypes.TEXT,
      spentReadingMinutes: DataTypes.INTEGER,
      remainingTimeMinutes: DataTypes.INTEGER,
      ...stamps
    },
    { sequelize, tableName: 'kobo_reading_states' }
  )

  KoboSyncedBook.init(
    {
      id: uuid,
      deviceId: { type: DataTypes.UUID, allowNull: false },
      holdingId: { type: DataTypes.UUID, allowNull: false },
      archived: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      syncedAt: { type: DataTypes.DATE(3), allowNull: false },
      ...stamps
    },
    { sequelize, tableName: 'kobo_synced_books' }
  )
}
