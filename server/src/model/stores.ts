import { DataTypes, Model, type Sequelize } from 'sequelize'
import { jsonColumn, uuidKey } from './columns.js'

/* eslint-disable @typescript-eslint/no-explicit-any */
export class StoreAccount extends Model<any, any> {}
export class StoreTitle extends Model<any, any> {}
/* eslint-enable @typescript-eslint/no-explicit-any */

export const STORE_ACCOUNT_STATUSES = ['linking', 'linked', 'sign-in'] as const
export const STORE_TITLE_STATUSES = ['new', 'queued', 'downloading', 'unlocking', 'filing', 'imported', 'failed', 'unavailable', 'excluded'] as const
export type StoreTitleStatus = (typeof STORE_TITLE_STATUSES)[number]
export const STORE_ERROR_KINDS = ['throttled', 'sign-in', 'licence', 'network', 'disk', 'unlock', 'other'] as const
export type StoreErrorKind = (typeof STORE_ERROR_KINDS)[number]

/** What a store title says about itself, kept as JSON. */
export interface StoreTitleInfo {
  subtitle?: string
  authors?: string[]
  narrators?: string[]
  series?: { name: string; position?: string }[]
  publisher?: string
  language?: string
  releaseDate?: string
  isbn?: string
  asin?: string
  description?: string
  runtimeSec?: number
  coverUrl?: string
  unavailableReason?: string
  progress?: number
}

const oneOf = (values: readonly string[]) => ({ isIn: [values as string[]] })
const stamps = { createdAt: DataTypes.DATE(3), updatedAt: DataTypes.DATE(3) }

export function initStoreModels(sequelize: Sequelize) {
  StoreAccount.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      pluginId: { type: DataTypes.STRING(120), allowNull: false },
      store: { type: DataTypes.STRING(40), allowNull: false },
      name: { type: DataTypes.STRING(255), allowNull: false },
      region: DataTypes.STRING(20),
      regions: jsonColumn('regions', []),
      status: { type: DataTypes.STRING(20), allowNull: false, validate: oneOf(STORE_ACCOUNT_STATUSES) },
      credentials: DataTypes.TEXT,
      pending: DataTypes.TEXT,
      keyFingerprint: DataTypes.STRING(16),
      libraryId: DataTypes.UUID,
      scan: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      autoDownload: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      pausedUntil: DataTypes.DATE(3),
      lastSyncAt: DataTypes.DATE(3),
      lastCheckAt: DataTypes.DATE(3),
      lastCheck: jsonColumn('lastCheck', null),
      lastError: DataTypes.TEXT,
      ...stamps
    },
    { sequelize, tableName: 'store_accounts' }
  )
  StoreTitle.init(
    {
      id: uuidKey,
      accountId: { type: DataTypes.UUID, allowNull: false },
      storeId: { type: DataTypes.STRING(120), allowNull: false },
      kind: { type: DataTypes.STRING(20), allowNull: false, validate: oneOf(['ebook', 'audiobook', 'podcast']) },
      title: { type: DataTypes.STRING(500), allowNull: false },
      info: jsonColumn('info', {}),
      extra: jsonColumn('extra', null),
      region: DataTypes.STRING(20),
      purchasedAt: DataTypes.DATE(3),
      downloadable: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      status: { type: DataTypes.STRING(20), allowNull: false, validate: oneOf(STORE_TITLE_STATUSES) },
      progress: { type: DataTypes.DOUBLE, allowNull: false, defaultValue: 0 },
      error: DataTypes.TEXT,
      errorKind: DataTypes.STRING(20),
      attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      retryAfter: DataTypes.DATE(3),
      workId: DataTypes.UUID,
      storeHoldingId: DataTypes.UUID,
      localHoldingId: DataTypes.UUID,
      downloadedAt: DataTypes.DATE(3),
      lastSeenAt: DataTypes.DATE(3),
      ...stamps
    },
    { sequelize, tableName: 'store_titles' }
  )
}
