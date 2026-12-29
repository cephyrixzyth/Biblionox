import { DataTypes, Model, type Sequelize } from 'sequelize'
import { jsonColumn, uuidKey } from './columns.js'

/* eslint-disable @typescript-eslint/no-explicit-any */
export class IndexerConnection extends Model<any, any> {}
export class ClientConnection extends Model<any, any> {}
export class QualityProfile extends Model<any, any> {}
export class Follow extends Model<any, any> {}
export class WantedItem extends Model<any, any> {}
export class Download extends Model<any, any> {}
export class BlocklistEntry extends Model<any, any> {}
export class BookRequest extends Model<any, any> {}
export class ReadingListLine extends Model<any, any> {}
/* eslint-enable @typescript-eslint/no-explicit-any */

export const ACQUIRE_FORMATS = ['ebook', 'audiobook', 'comic'] as const
export type AcquireFormat = (typeof ACQUIRE_FORMATS)[number]
export const WANTED_STATUSES = ['wanted', 'upcoming', 'grabbed', 'imported', 'ignored'] as const
export type WantedStatus = (typeof WANTED_STATUSES)[number]
export const DOWNLOAD_STATUSES = ['sent', 'downloading', 'completed', 'importing', 'imported', 'failed', 'removed'] as const
export type DownloadStatusName = (typeof DOWNLOAD_STATUSES)[number]
export const REQUEST_STATUSES = ['pending', 'approved', 'declined', 'downloading', 'available', 'failed'] as const
export type RequestStatus = (typeof REQUEST_STATUSES)[number]
export const FOLLOW_KINDS = ['author', 'series', 'magazine'] as const

const oneOf = (values: readonly string[]) => ({ isIn: [values as string[]] })
const stamps = { createdAt: DataTypes.DATE(3), updatedAt: DataTypes.DATE(3) }

export function initAcquisitionModels(sequelize: Sequelize) {
  const connection = {
    id: uuidKey,
    name: { type: DataTypes.STRING(120), allowNull: false },
    pluginId: { type: DataTypes.STRING(120), allowNull: false },
    settings: jsonColumn('settings', {}),
    enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    priority: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 25 },
    lastError: DataTypes.TEXT,
    ...stamps
  }
  IndexerConnection.init(
    { ...connection, kinds: jsonColumn('kinds', [...ACQUIRE_FORMATS]), rss: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true }, failingSince: DataTypes.DATE(3) },
    { sequelize, tableName: 'indexers' }
  )
  ClientConnection.init(
    {
      ...connection,
      category: DataTypes.STRING(120),
      remotePath: DataTypes.TEXT,
      localPath: DataTypes.TEXT,
      removeAfterImport: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false }
    },
    { sequelize, tableName: 'download_clients' }
  )
  QualityProfile.init(
    {
      id: uuidKey,
      name: { type: DataTypes.STRING(120), allowNull: false },
      kind: { type: DataTypes.STRING(20), allowNull: false, validate: oneOf(ACQUIRE_FORMATS) },
      rules: jsonColumn('rules', {}),
      isDefault: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      ...stamps
    },
    { sequelize, tableName: 'quality_profiles' }
  )
  Follow.init(
    {
      id: uuidKey,
      kind: { type: DataTypes.STRING(20), allowNull: false, validate: oneOf(FOLLOW_KINDS) },
      name: { type: DataTypes.STRING(500), allowNull: false },
      contributorId: DataTypes.UUID,
      seriesId: DataTypes.UUID,
      libraryId: DataTypes.UUID,
      formats: jsonColumn('formats', ['ebook']),
      profileIds: jsonColumn('profileIds', {}),
      since: DataTypes.STRING(10),
      weekly: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      lastCheckedAt: DataTypes.DATE(3),
      others: jsonColumn('others', []),
      createdBy: DataTypes.UUID,
      ...stamps
    },
    { sequelize, tableName: 'follows' }
  )
  WantedItem.init(
    {
      id: uuidKey,
      workId: { type: DataTypes.UUID, allowNull: false },
      format: { type: DataTypes.STRING(20), allowNull: false, validate: oneOf(ACQUIRE_FORMATS) },
      libraryId: DataTypes.UUID,
      profileId: DataTypes.UUID,
      status: { type: DataTypes.STRING(20), allowNull: false, validate: oneOf(WANTED_STATUSES) },
      releaseDate: DataTypes.STRING(10),
      followId: DataTypes.UUID,
      requestId: DataTypes.UUID,
      lastSearchedAt: DataTypes.DATE(3),
      searchCount: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      nextSearchAt: DataTypes.DATE(3),
      failures: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      preferId: DataTypes.UUID,
      holdHours: DataTypes.INTEGER,
      holdFrom: DataTypes.DATE(3),
      ...stamps
    },
    { sequelize, tableName: 'wanted_items' }
  )
  Download.init(
    {
      id: uuidKey,
      wantedId: DataTypes.UUID,
      workId: DataTypes.UUID,
      format: { type: DataTypes.STRING(20), allowNull: false },
      indexerId: DataTypes.UUID,
      clientId: { type: DataTypes.UUID, allowNull: false },
      protocol: { type: DataTypes.STRING(20), allowNull: false },
      title: { type: DataTypes.STRING(500), allowNull: false },
      guid: { type: DataTypes.STRING(500), allowNull: false },
      release: jsonColumn('release', {}),
      ref: DataTypes.STRING(255),
      status: { type: DataTypes.STRING(20), allowNull: false, validate: oneOf(DOWNLOAD_STATUSES) },
      progress: { type: DataTypes.DOUBLE, allowNull: false, defaultValue: 0 },
      outputPath: DataTypes.TEXT,
      progressAt: DataTypes.DATE(3),
      seenAt: DataTypes.DATE(3),
      error: DataTypes.TEXT,
      report: jsonColumn('report', null),
      holdingId: DataTypes.UUID,
      origin: { type: DataTypes.STRING(20), allowNull: false, validate: oneOf(['auto', 'manual', 'request']) },
      ...stamps
    },
    { sequelize, tableName: 'downloads' }
  )
  BlocklistEntry.init(
    {
      id: uuidKey,
      guid: { type: DataTypes.STRING(500), allowNull: false },
      indexerId: DataTypes.UUID,
      title: { type: DataTypes.STRING(500), allowNull: false },
      reason: DataTypes.TEXT,
      workId: DataTypes.UUID,
      createdAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'release_blocklist', updatedAt: false }
  )
  ReadingListLine.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      key: { type: DataTypes.STRING(191), allowNull: false },
      createdAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'reading_list_lines', updatedAt: false }
  )
  BookRequest.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      title: { type: DataTypes.STRING(500), allowNull: false },
      author: DataTypes.STRING(255),
      isbn: DataTypes.STRING(17),
      format: { type: DataTypes.STRING(20), allowNull: false, validate: oneOf(ACQUIRE_FORMATS) },
      candidate: jsonColumn('candidate', null),
      status: { type: DataTypes.STRING(20), allowNull: false, validate: oneOf(REQUEST_STATUSES) },
      note: DataTypes.TEXT,
      reply: DataTypes.TEXT,
      decidedBy: DataTypes.UUID,
      decidedAt: DataTypes.DATE(3),
      workId: DataTypes.UUID,
      wantedId: DataTypes.UUID,
      ...stamps
    },
    { sequelize, tableName: 'book_requests' }
  )
}
