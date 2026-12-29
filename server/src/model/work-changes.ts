import { DataTypes, Model, type Sequelize } from 'sequelize'
import { jsonColumn, uuidKey } from './columns.js'

/* eslint-disable @typescript-eslint/no-explicit-any */
export class WorkChange extends Model<any, any> {}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Called from initModels. */
export function initWorkChangeModel(sequelize: Sequelize) {
  WorkChange.init(
    {
      id: uuidKey,
      workId: { type: DataTypes.UUID, allowNull: false },
      seq: { type: DataTypes.INTEGER, allowNull: false },
      kind: { type: DataTypes.STRING(10), allowNull: false },
      by: DataTypes.STRING(100),
      from: DataTypes.STRING(80),
      before: jsonColumn('before'),
      createdAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'work_changes', updatedAt: false }
  )
}
