import { DataTypes, Model, type Sequelize } from 'sequelize'
import { jsonColumn, uuidKey } from './columns.js'

/* eslint-disable @typescript-eslint/no-explicit-any */
export class BookTextFile extends Model<any, any> {}
export class BookText extends Model<any, any> {}
export class BookGuide extends Model<any, any> {}
export class BookGuidePart extends Model<any, any> {}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Called from initModels. */
export function initSearchModels(sequelize: Sequelize) {
  BookTextFile.init(
    {
      id: uuidKey,
      fileId: { type: DataTypes.UUID, allowNull: false },
      workId: { type: DataTypes.UUID, allowNull: false },
      mtime: DataTypes.DATE(3),
      size: DataTypes.BIGINT,
      // done, empty (no text found) or failed
      status: { type: DataTypes.STRING(10), allowNull: false },
      passages: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      error: DataTypes.TEXT,
      indexedAt: { type: DataTypes.DATE(3), allowNull: false }
    },
    { sequelize, tableName: 'book_text_files', timestamps: false }
  )
  BookText.init(
    {
      id: uuidKey,
      textFileId: { type: DataTypes.UUID, allowNull: false },
      workId: { type: DataTypes.UUID, allowNull: false },
      seq: { type: DataTypes.INTEGER, allowNull: false },
      href: DataTypes.STRING(500),
      chapter: DataTypes.STRING(500),
      text: { type: DataTypes.TEXT, allowNull: false },
      norm: { type: DataTypes.TEXT, allowNull: false }
    },
    { sequelize, tableName: 'book_text', timestamps: false }
  )
  BookGuide.init(
    {
      id: uuidKey,
      textFileId: { type: DataTypes.UUID, allowNull: false },
      workId: { type: DataTypes.UUID, allowNull: false },
      textIndexedAt: { type: DataTypes.DATE(3), allowNull: false },
      model: DataTypes.STRING(200),
      parts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      chars: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      wantedPart: { type: DataTypes.INTEGER, allowNull: false, defaultValue: -1 },
      jobId: DataTypes.UUID,
      createdAt: DataTypes.DATE(3),
      updatedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'book_guides' }
  )
  BookGuidePart.init(
    {
      id: uuidKey,
      guideId: { type: DataTypes.UUID, allowNull: false },
      idx: { type: DataTypes.INTEGER, allowNull: false },
      fromSeq: { type: DataTypes.INTEGER, allowNull: false },
      toSeq: { type: DataTypes.INTEGER, allowNull: false },
      startChar: { type: DataTypes.INTEGER, allowNull: false },
      chars: { type: DataTypes.INTEGER, allowNull: false },
      chapter: DataTypes.STRING(500),
      summary: DataTypes.TEXT,
      story: DataTypes.TEXT,
      entries: jsonColumn('entries', null),
      writtenAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'book_guide_parts', timestamps: false }
  )
}
