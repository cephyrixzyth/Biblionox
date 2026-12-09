import { DataTypes, Model, type Sequelize } from 'sequelize'
import { jsonColumn, uuidKey } from './columns.js'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class ReadAlong extends Model<any, any> {}

export const READALONG_STATUSES = ['pending', 'ready'] as const

/** Called from initModels. */
export function initReadAlongModel(sequelize: Sequelize) {
  ReadAlong.init(
    {
      id: uuidKey,
      workId: { type: DataTypes.UUID, allowNull: false },
      textFileId: { type: DataTypes.UUID, allowNull: false },
      audioHoldingId: { type: DataTypes.UUID, allowNull: false },
      audioFileIds: { ...jsonColumn('audioFileIds', []), allowNull: false },
      status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'pending', validate: { isIn: [READALONG_STATUSES as unknown as string[]] } },
      language: { type: DataTypes.STRING(35), allowNull: false },
      model: DataTypes.STRING(40),
      inputKey: { type: DataTypes.STRING(64), allowNull: false },
      jobId: DataTypes.UUID,
      stage: DataTypes.STRING(20),
      progress: { type: DataTypes.DOUBLE, allowNull: false, defaultValue: 0 },
      stats: jsonColumn('stats', null),
      data: DataTypes.TEXT,
      createdBy: DataTypes.UUID,
      createdAt: DataTypes.DATE(3),
      updatedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'readalongs' }
  )
}
