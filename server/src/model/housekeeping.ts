import { DataTypes, Model, type Sequelize } from 'sequelize'
import { jsonColumn, uuidKey } from './columns.js'

/* eslint-disable @typescript-eslint/no-explicit-any */
export class InboxItem extends Model<any, any> {}
/** A book file on its way in from someone's browser (see housekeeping/uploads.ts). */
export class Upload extends Model<any, any> {}
export class FileBatch extends Model<any, any> {}
export class FileOperation extends Model<any, any> {}
export class Room extends Model<any, any> {}
export class Shelf extends Model<any, any> {}
export class HealthIgnore extends Model<any, any> {}
export class LibraryExclusion extends Model<any, any> {}
export class NameAlias extends Model<any, any> {}
export class AudioFeed extends Model<any, any> {}
export class ShareLink extends Model<any, any> {}
export class ActivityEvent extends Model<any, any> {}
/* eslint-enable @typescript-eslint/no-explicit-any */

export function initHousekeepingModels(sequelize: Sequelize) {
  Upload.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      name: { type: DataTypes.STRING(255), allowNull: false },
      folder: DataTypes.STRING(255),
      size: { type: DataTypes.BIGINT, allowNull: false },
      modified: { type: DataTypes.BIGINT, allowNull: false },
      createdAt: DataTypes.DATE(3),
      updatedAt: DataTypes.DATE(3),
      doneAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'uploads' }
  )
  InboxItem.init(
    {
      id: uuidKey,
      path: { type: DataTypes.TEXT, allowNull: false },
      pathHash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
      status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'new', validate: { isIn: [['new', 'accepting', 'accepted', 'rejected']] } },
      format: { type: DataTypes.STRING(20), allowNull: false },
      detected: jsonColumn('detected', {}),
      candidates: jsonColumn('candidates', []),
      size: DataTypes.BIGINT,
      libraryId: DataTypes.UUID,
      workId: DataTypes.UUID,
      createdAt: DataTypes.DATE(3),
      updatedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'inbox_items' }
  )

  FileBatch.init(
    {
      id: uuidKey,
      kind: { type: DataTypes.STRING(20), allowNull: false },
      label: { type: DataTypes.STRING(500), allowNull: false },
      status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'applied' },
      ref: DataTypes.UUID,
      count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      undoneAt: DataTypes.DATE(3),
      createdAt: DataTypes.DATE(3),
      updatedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'file_batches' }
  )

  FileOperation.init(
    {
      id: uuidKey,
      batchId: { type: DataTypes.UUID, allowNull: false },
      seq: { type: DataTypes.INTEGER, allowNull: false },
      fileId: DataTypes.UUID,
      holdingId: DataTypes.UUID,
      fromPath: { type: DataTypes.TEXT, allowNull: false },
      toPath: { type: DataTypes.TEXT, allowNull: false },
      fromFolder: DataTypes.TEXT,
      toFolder: DataTypes.TEXT
    },
    { sequelize, tableName: 'file_operations', timestamps: false }
  )

  Room.init(
    {
      id: uuidKey,
      name: { type: DataTypes.STRING(120), allowNull: false },
      note: DataTypes.TEXT,
      position: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 }
    },
    { sequelize, tableName: 'rooms' }
  )

  Shelf.init(
    {
      id: uuidKey,
      roomId: { type: DataTypes.UUID, allowNull: false },
      name: { type: DataTypes.STRING(120), allowNull: false },
      note: DataTypes.TEXT,
      position: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 }
    },
    { sequelize, tableName: 'shelves' }
  )

  HealthIgnore.init(
    { issue: { type: DataTypes.STRING(200), primaryKey: true }, createdAt: DataTypes.DATE },
    { sequelize, tableName: 'health_ignores', updatedAt: false }
  )

  LibraryExclusion.init(
    {
      pathHash: { type: DataTypes.STRING(64), primaryKey: true },
      path: { type: DataTypes.TEXT, allowNull: false },
      reason: { type: DataTypes.STRING(40), allowNull: false, defaultValue: 'duplicate' },
      createdAt: DataTypes.DATE
    },
    { sequelize, tableName: 'library_exclusions', updatedAt: false }
  )

  NameAlias.init(
    {
      id: uuidKey,
      kind: { type: DataTypes.STRING(20), allowNull: false, validate: { isIn: [['contributor', 'series']] } },
      nameKey: { type: DataTypes.STRING(190), allowNull: false },
      name: { type: DataTypes.STRING(500), allowNull: false },
      targetId: { type: DataTypes.UUID, allowNull: false },
      createdAt: DataTypes.DATE
    },
    { sequelize, tableName: 'name_aliases', updatedAt: false }
  )

  AudioFeed.init(
    {
      id: uuidKey,
      tokenHash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
      userId: { type: DataTypes.UUID, allowNull: false },
      workId: { type: DataTypes.UUID, allowNull: false },
      holdingId: { type: DataTypes.UUID, allowNull: false },
      lastUsedAt: DataTypes.DATE,
      createdAt: DataTypes.DATE
    },
    { sequelize, tableName: 'audio_feeds', updatedAt: false }
  )

  ShareLink.init(
    {
      id: uuidKey,
      tokenHash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
      userId: { type: DataTypes.UUID, allowNull: false },
      workId: DataTypes.UUID,
      shelfId: DataTypes.UUID,
      /** JSON: the name and parts of a link to someone's own reading. */
      profile: DataTypes.TEXT,
      downloads: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      expiresAt: DataTypes.DATE(3),
      lastUsedAt: DataTypes.DATE(3),
      createdAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'share_links', updatedAt: false }
  )

  ActivityEvent.init(
    {
      id: uuidKey,
      at: { type: DataTypes.DATE(3), allowNull: false },
      userId: DataTypes.UUID,
      username: DataTypes.STRING(100),
      action: { type: DataTypes.STRING(120), allowNull: false },
      workId: DataTypes.UUID,
      summary: DataTypes.TEXT
    },
    { sequelize, tableName: 'activity_events', timestamps: false }
  )

  Room.hasMany(Shelf, { foreignKey: { name: 'roomId', allowNull: false }, as: 'shelves' })
  Shelf.belongsTo(Room, { foreignKey: { name: 'roomId', allowNull: false }, as: 'room' })
  FileBatch.hasMany(FileOperation, { foreignKey: { name: 'batchId', allowNull: false }, as: 'operations' })
}
