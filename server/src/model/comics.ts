import { DataTypes, Model, type Sequelize } from 'sequelize'
import { jsonColumn, uuidKey } from './columns.js'

/* eslint-disable @typescript-eslint/no-explicit-any */
export class SourceConnection extends Model<any, any> {}
export class ComicFollow extends Model<any, any> {}
export class ComicChapter extends Model<any, any> {}
/* eslint-enable @typescript-eslint/no-explicit-any */

export const MONITOR_MODES = ['all', 'new', 'none'] as const
export type MonitorMode = (typeof MONITOR_MODES)[number]

/**
 * new: seen, not wanted (the follow only wants later chapters, or tracks only).
 * wanted: to download. waiting: held back for a preferred group's release.
 * skipped: another release of the same chapter was taken, or the group is blocked.
 */
export const CHAPTER_STATUSES = ['new', 'wanted', 'waiting', 'queued', 'downloading', 'downloaded', 'failed', 'skipped', 'ignored'] as const
export type ChapterStatus = (typeof CHAPTER_STATUSES)[number]

/** Scanlator preferences for one series. Names are compared without case. */
export interface GroupPrefs {
  /** Groups to take first, best first. */
  prefer?: string[]
  /** Groups never taken. */
  block?: string[]
  /** Days to wait for a preferred group before taking another group's release. */
  patienceDays?: number
}

/** What the source said about a followed series, kept as JSON. */
export interface FollowInfo {
  coverUrl?: string
  authors?: string[]
  artists?: string[]
  description?: string
  genres?: string[]
  status?: string
  url?: string
  lang?: string
  catalogueName?: string
}

const oneOf = (values: readonly string[]) => ({ isIn: [values as string[]] })
const stamps = { createdAt: DataTypes.DATE(3), updatedAt: DataTypes.DATE(3) }

export function initComicModels(sequelize: Sequelize) {
  SourceConnection.init(
    {
      id: uuidKey,
      name: { type: DataTypes.STRING(120), allowNull: false },
      pluginId: { type: DataTypes.STRING(120), allowNull: false },
      settings: jsonColumn('settings', {}),
      enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      priority: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 25 },
      allowNsfw: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      lastError: DataTypes.TEXT,
      failingSince: DataTypes.DATE(3),
      ...stamps
    },
    { sequelize, tableName: 'source_connections' }
  )
  ComicFollow.init(
    {
      id: uuidKey,
      connectionId: { type: DataTypes.UUID, allowNull: false },
      catalogueId: { type: DataTypes.STRING(120), allowNull: false },
      seriesKey: { type: DataTypes.STRING(500), allowNull: false },
      title: { type: DataTypes.STRING(500), allowNull: false },
      info: jsonColumn('info', {}),
      seriesId: DataTypes.UUID,
      libraryId: DataTypes.UUID,
      monitor: { type: DataTypes.STRING(10), allowNull: false, validate: oneOf(MONITOR_MODES) },
      groups: jsonColumn('groups', {}),
      smartChecks: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      lastCheckedAt: DataTypes.DATE(3),
      nextCheckAt: DataTypes.DATE(3),
      lastFoundAt: DataTypes.DATE(3),
      checkFailures: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      lastError: DataTypes.TEXT,
      createdBy: DataTypes.UUID,
      ...stamps
    },
    { sequelize, tableName: 'comic_follows' }
  )
  ComicChapter.init(
    {
      id: uuidKey,
      followId: { type: DataTypes.UUID, allowNull: false },
      chapterKey: { type: DataTypes.STRING(500), allowNull: false },
      name: { type: DataTypes.STRING(500), allowNull: false },
      number: DataTypes.DOUBLE,
      numberText: DataTypes.STRING(20),
      volume: DataTypes.STRING(20),
      scanlator: DataTypes.STRING(255),
      url: DataTypes.TEXT,
      uploadedAt: DataTypes.DATE(3),
      foundAt: { type: DataTypes.DATE(3), allowNull: false },
      status: { type: DataTypes.STRING(20), allowNull: false, validate: oneOf(CHAPTER_STATUSES) },
      reason: DataTypes.TEXT,
      pageCount: DataTypes.INTEGER,
      attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      error: DataTypes.TEXT,
      workId: DataTypes.UUID,
      holdingId: DataTypes.UUID,
      downloadedAt: DataTypes.DATE(3),
      ...stamps
    },
    { sequelize, tableName: 'comic_chapters' }
  )
}
