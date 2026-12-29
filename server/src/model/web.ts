import { DataTypes, Model, type Sequelize } from 'sequelize'
import { jsonColumn, uuidKey } from './columns.js'

/* eslint-disable @typescript-eslint/no-explicit-any */
export class WebArticle extends Model<any, any> {}
export class Serial extends Model<any, any> {}
export class SerialChapter extends Model<any, any> {}
export class Catalogue extends Model<any, any> {}
export class RemoteFolder extends Model<any, any> {}
/* eslint-enable @typescript-eslint/no-explicit-any */

/**
 * Where a serial's text comes from. auto: the feed when it carries whole chapters, else each
 * chapter's page where the site allows it. feed: never anything but the feed. page: always the page.
 */
export const SERIAL_PAGES = ['auto', 'feed', 'page'] as const
export type SerialPages = (typeof SERIAL_PAGES)[number]
/** new: its text isn't in yet. text: whole. excerpt: only what the feed said, with a link to the rest. */
export const SERIAL_CHAPTER_STATUSES = ['new', 'text', 'excerpt'] as const

const oneOf = (values: readonly string[]) => ({ isIn: [values as string[]] })
const stamps = { createdAt: DataTypes.DATE(3), updatedAt: DataTypes.DATE(3) }

/** Called from initModels. */
export function initWebModels(sequelize: Sequelize) {
  Catalogue.init(
    { id: uuidKey, name: { type: DataTypes.STRING(200), allowNull: false }, url: { type: DataTypes.TEXT, allowNull: false }, username: DataTypes.STRING(200), password: DataTypes.TEXT, ...stamps },
    { sequelize, tableName: 'catalogues' }
  )
  RemoteFolder.init(
    {
      id: uuidKey,
      libraryId: { type: DataTypes.UUID, allowNull: false },
      kind: { type: DataTypes.STRING(10), allowNull: false, validate: oneOf(['webdav', 'sftp', 'gdrive', 'dropbox', 'onedrive']) },
      url: { type: DataTypes.TEXT, allowNull: false },
      username: DataTypes.STRING(200),
      password: DataTypes.TEXT,
      privateKey: DataTypes.TEXT,
      hostKey: DataTypes.STRING(100),
      folder: { type: DataTypes.TEXT, allowNull: false },
      removeGone: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      checkedAt: DataTypes.DATE(3),
      lastError: DataTypes.TEXT,
      report: jsonColumn('report', null),
      ...stamps
    },
    { sequelize, tableName: 'remote_folders' }
  )
  WebArticle.init(
    { id: uuidKey, workId: { type: DataTypes.UUID, allowNull: false }, url: { type: DataTypes.TEXT, allowNull: false }, urlHash: { type: DataTypes.STRING(64), allowNull: false }, site: DataTypes.STRING(200), savedBy: DataTypes.UUID, ...stamps },
    { sequelize, tableName: 'web_articles' }
  )
  Serial.init(
    {
      id: uuidKey,
      workId: DataTypes.UUID,
      fileId: DataTypes.UUID,
      libraryId: DataTypes.UUID,
      addedBy: DataTypes.UUID,
      feedUrl: { type: DataTypes.TEXT, allowNull: false },
      feedHash: { type: DataTypes.STRING(64), allowNull: false },
      title: { type: DataTypes.STRING(500), allowNull: false },
      author: DataTypes.STRING(255),
      description: DataTypes.TEXT,
      siteUrl: DataTypes.TEXT,
      imageUrl: DataTypes.TEXT,
      language: DataTypes.STRING(35),
      pages: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'auto', validate: oneOf(SERIAL_PAGES) },
      paused: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      checkEveryHours: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 6 },
      etag: DataTypes.STRING(255),
      lastModified: DataTypes.STRING(100),
      lastCheckedAt: DataTypes.DATE(3),
      nextCheckAt: DataTypes.DATE(3),
      lastError: DataTypes.TEXT,
      failures: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      ...stamps
    },
    { sequelize, tableName: 'serials' }
  )
  SerialChapter.init(
    {
      id: uuidKey,
      serialId: { type: DataTypes.UUID, allowNull: false },
      number: { type: DataTypes.INTEGER, allowNull: false },
      guidHash: { type: DataTypes.STRING(64), allowNull: false },
      title: { type: DataTypes.STRING(500), allowNull: false },
      link: DataTypes.TEXT,
      publishedAt: DataTypes.DATE(3),
      status: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'new', validate: oneOf(SERIAL_CHAPTER_STATUSES) },
      tries: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      html: DataTypes.TEXT('long'),
      ...stamps
    },
    { sequelize, tableName: 'serial_chapters' }
  )
}
