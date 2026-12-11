import { DataTypes, Model, type Sequelize } from 'sequelize'
import { uuidKey } from './columns.js'

/* eslint-disable @typescript-eslint/no-explicit-any */
export class BookTextFile extends Model<any, any> {}
export class BookText extends Model<any, any> {}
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
}
