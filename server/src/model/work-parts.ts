import { DataTypes, Model, type Sequelize } from 'sequelize'
import { uuidKey } from './columns.js'

/* eslint-disable @typescript-eslint/no-explicit-any */
export class WorkPart extends Model<any, any> {}
export class WorkPartRead extends Model<any, any> {}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Called from initModels. */
export function initWorkPartModels(sequelize: Sequelize) {
  WorkPart.init(
    {
      id: uuidKey,
      workId: { type: DataTypes.UUID, allowNull: false },
      position: { type: DataTypes.INTEGER, allowNull: false },
      title: { type: DataTypes.STRING(300), allowNull: false },
      authors: DataTypes.STRING(300)
    },
    { sequelize, tableName: 'work_parts', timestamps: false }
  )
  WorkPartRead.init(
    {
      id: uuidKey,
      partId: { type: DataTypes.UUID, allowNull: false },
      userId: { type: DataTypes.UUID, allowNull: false },
      readAt: { type: DataTypes.DATE(3), allowNull: false }
    },
    { sequelize, tableName: 'work_part_reads', timestamps: false }
  )
}
