import { DataTypes, Model, type Sequelize } from 'sequelize'
import { jsonColumn, uuidKey } from './columns.js'

/* eslint-disable @typescript-eslint/no-explicit-any */
export class UserPreferences extends Model<any, any> {}
export class ReaderFont extends Model<any, any> {}
export class VocabularyWord extends Model<any, any> {}
export class Pronunciation extends Model<any, any> {}
export class Narration extends Model<any, any> {}
export class ReadingView extends Model<any, any> {}
/* eslint-enable @typescript-eslint/no-explicit-any */

export const WORD_STATES = ['new', 'learning', 'known'] as const
export type WordState = (typeof WORD_STATES)[number]
export const FONT_FORMATS = ['woff2', 'woff', 'ttf', 'otf'] as const
export const NARRATION_STATUSES = ['queued', 'running', 'ready', 'failed', 'cancelled'] as const

/** Called from initModels. */
export function initReadingModels(sequelize: Sequelize) {
  UserPreferences.init(
    {
      userId: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
      locale: DataTypes.STRING(35),
      reader: jsonColumn('reader', {}),
      home: jsonColumn('home', null),
      tour: jsonColumn('tour', null),
      layouts: jsonColumn('layouts', null),
      createdAt: DataTypes.DATE(3),
      updatedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'user_preferences' }
  )
  ReadingView.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      scope: { type: DataTypes.STRING(10), allowNull: false, validate: { isIn: [['book', 'series']] } },
      targetId: { type: DataTypes.UUID, allowNull: false },
      settings: jsonColumn('settings', {}),
      createdAt: DataTypes.DATE(3),
      updatedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'reading_views' }
  )
  ReaderFont.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      family: { type: DataTypes.STRING(100), allowNull: false },
      format: { type: DataTypes.STRING(10), allowNull: false, validate: { isIn: [FONT_FORMATS as unknown as string[]] } },
      size: { type: DataTypes.INTEGER, allowNull: false },
      data: { type: DataTypes.TEXT, allowNull: false },
      createdAt: DataTypes.DATE(3),
      updatedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'reader_fonts' }
  )
  Pronunciation.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      workId: { type: DataTypes.UUID, allowNull: true },
      seriesId: { type: DataTypes.UUID, allowNull: true },
      term: { type: DataTypes.STRING(100), allowNull: false },
      say: { type: DataTypes.STRING(200), allowNull: false },
      createdAt: DataTypes.DATE(3),
      updatedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'pronunciations' }
  )
  VocabularyWord.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      word: { type: DataTypes.STRING(200), allowNull: false },
      term: { type: DataTypes.STRING(200), allowNull: false },
      language: { type: DataTypes.STRING(35), allowNull: false },
      context: DataTypes.TEXT,
      definition: DataTypes.TEXT,
      note: DataTypes.TEXT,
      workId: DataTypes.UUID,
      locator: DataTypes.TEXT,
      state: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'new', validate: { isIn: [WORD_STATES as unknown as string[]] } },
      lookups: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
      createdAt: DataTypes.DATE(3),
      updatedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'vocabulary_words' }
  )
  Narration.init(
    {
      id: uuidKey,
      workId: { type: DataTypes.UUID, allowNull: false },
      textFileId: { type: DataTypes.UUID, allowNull: false },
      voice: { type: DataTypes.STRING(100), allowNull: false },
      speed: { type: DataTypes.DOUBLE, allowNull: false, defaultValue: 1 },
      status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'queued', validate: { isIn: [NARRATION_STATUSES as unknown as string[]] } },
      stage: DataTypes.STRING(20),
      progress: { type: DataTypes.DOUBLE, allowNull: false, defaultValue: 0 },
      error: DataTypes.TEXT,
      jobId: DataTypes.UUID,
      holdingId: DataTypes.UUID,
      createdBy: DataTypes.UUID,
      chapters: jsonColumn('chapters'),
      voices: jsonColumn('voices'),
      createdAt: DataTypes.DATE(3),
      updatedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'narrations' }
  )
}
