import { DataTypes, Model, type Sequelize } from 'sequelize'
import { jsonColumn, uuidKey } from './columns.js'

/* eslint-disable @typescript-eslint/no-explicit-any */
export class TrackerAccount extends Model<any, any> {}
export class TrackerLink extends Model<any, any> {}
export class TrackerExport extends Model<any, any> {}
export class HistoryPending extends Model<any, any> {}
/* eslint-enable @typescript-eslint/no-explicit-any */

export const TRACKER_ACCOUNT_STATUSES = ['linking', 'linked', 'sign-in'] as const
export const TRACKER_LINK_STATUSES = ['linked', 'unmatched', 'ignored'] as const

/** What an account syncs. Defaults come from what the plugin can do. */
export interface TrackerOptions {
  push?: boolean
  pull?: boolean
  ratings?: boolean
  highlights?: boolean
}

/** One history entry from an import, kept until the book is in the library. */
export interface PendingHistory {
  status?: 'want' | 'reading' | 'paused' | 'finished' | 'dnf'
  rating?: number
  review?: string
  reviewSpoilers?: boolean
  favourite?: boolean
  /** Read-throughs, oldest first; dates are ISO. */
  reads?: { startedAt?: string; finishedAt?: string; outcome: 'reading' | 'finished' | 'dnf' }[]
  shelves?: string[]
  isbns?: string[]
  authors?: string[]
}

const oneOf = (values: readonly string[]) => ({ isIn: [values as string[]] })
const stamps = { createdAt: DataTypes.DATE(3), updatedAt: DataTypes.DATE(3) }

export function initTrackerModels(sequelize: Sequelize) {
  TrackerAccount.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      pluginId: { type: DataTypes.STRING(120), allowNull: false },
      name: DataTypes.STRING(255),
      status: { type: DataTypes.STRING(20), allowNull: false, validate: oneOf(TRACKER_ACCOUNT_STATUSES) },
      settings: jsonColumn('settings', {}),
      credentials: DataTypes.TEXT,
      pending: DataTypes.TEXT,
      keyFingerprint: DataTypes.STRING(16),
      options: jsonColumn('options', {}),
      lastSyncAt: DataTypes.DATE(3),
      lastPullAt: DataTypes.DATE(3),
      lastResult: jsonColumn('lastResult', null),
      lastError: DataTypes.TEXT,
      ...stamps
    },
    { sequelize, tableName: 'tracker_accounts' }
  )
  TrackerLink.init(
    {
      id: uuidKey,
      accountId: { type: DataTypes.UUID, allowNull: false },
      subjectType: { type: DataTypes.STRING(10), allowNull: false, validate: oneOf(['work', 'series']) },
      subjectId: { type: DataTypes.UUID, allowNull: false },
      status: { type: DataTypes.STRING(12), allowNull: false, validate: oneOf(TRACKER_LINK_STATUSES) },
      remoteId: DataTypes.STRING(120),
      url: DataTypes.STRING(500),
      title: DataTypes.STRING(500),
      candidates: jsonColumn('candidates', []),
      lastSent: jsonColumn('lastSent', null),
      lastSentAt: DataTypes.DATE(3),
      ...stamps
    },
    { sequelize, tableName: 'tracker_links' }
  )
  TrackerExport.init(
    {
      id: uuidKey,
      accountId: { type: DataTypes.UUID, allowNull: false },
      annotationId: { type: DataTypes.UUID, allowNull: false },
      digest: { type: DataTypes.STRING(64), allowNull: false },
      sentAt: { type: DataTypes.DATE(3), allowNull: false }
    },
    { sequelize, tableName: 'tracker_exports', timestamps: false }
  )
  HistoryPending.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      source: { type: DataTypes.STRING(40), allowNull: false },
      externalId: { type: DataTypes.STRING(120), allowNull: false },
      title: { type: DataTypes.STRING(500), allowNull: false },
      author: DataTypes.STRING(255),
      isbn: DataTypes.STRING(17),
      data: jsonColumn('data', {}),
      workId: DataTypes.UUID,
      appliedAt: DataTypes.DATE(3),
      ...stamps
    },
    { sequelize, tableName: 'history_pending' }
  )
  TrackerAccount.hasMany(TrackerLink, { foreignKey: 'accountId', as: 'links' })
  TrackerLink.belongsTo(TrackerAccount, { foreignKey: 'accountId', as: 'account' })
}
