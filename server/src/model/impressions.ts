import { DataTypes, Model, type Sequelize } from 'sequelize'
import { jsonColumn, uuidKey } from './columns.js'

/* eslint-disable @typescript-eslint/no-explicit-any */
export class BookImpression extends Model<any, any> {}
export class BookDetails extends Model<any, any> {}
export class ReadingHabits extends Model<any, any> {}
export class Challenge extends Model<any, any> {}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Called from initModels. */
export function initImpressionModels(sequelize: Sequelize) {
  const stamps = { createdAt: DataTypes.DATE(3), updatedAt: DataTypes.DATE(3) }
  BookImpression.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      workId: { type: DataTypes.UUID, allowNull: false },
      aspects: jsonColumn('aspects', {}),
      moods: jsonColumn('moods', []),
      pace: DataTypes.STRING(12),
      contentNotes: jsonColumn('contentNotes', []),
      ...stamps
    },
    { sequelize, tableName: 'book_impressions' }
  )
  BookDetails.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      workId: { type: DataTypes.UUID, allowNull: false },
      source: DataTypes.STRING(120),
      status: DataTypes.STRING(60),
      heat: DataTypes.INTEGER,
      tropes: jsonColumn('tropes', []),
      fields: jsonColumn('fields', {}),
      thoughts: jsonColumn('thoughts', {}),
      ...stamps
    },
    { sequelize, tableName: 'book_details' }
  )
  ReadingHabits.init(
    {
      userId: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
      remindAt: DataTypes.STRING(5),
      remindDays: jsonColumn('remindDays'),
      restDays: jsonColumn('restDays'),
      tz: { type: DataTypes.STRING(64), allowNull: false },
      remindedOn: DataTypes.STRING(10),
      ...stamps
    },
    { sequelize, tableName: 'reading_habits' }
  )
  Challenge.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      name: { type: DataTypes.STRING(120), allowNull: false },
      prompts: jsonColumn('prompts', []),
      openToOthers: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      groupId: DataTypes.UUID,
      ...stamps
    },
    { sequelize, tableName: 'challenges' }
  )
}
