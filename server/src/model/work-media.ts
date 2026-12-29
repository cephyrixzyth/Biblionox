import { DataTypes, Model, type Sequelize } from 'sequelize'
import { uuidKey } from './columns.js'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class WorkMedia extends Model<any, any> {}

/** Called from initModels. */
export function initWorkMediaModels(sequelize: Sequelize) {
  WorkMedia.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      workId: { type: DataTypes.UUID, allowNull: false },
      kind: { type: DataTypes.STRING(10), allowNull: false },
      title: DataTypes.STRING(200),
      place: DataTypes.STRING(100),
      shared: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      file: { type: DataTypes.STRING(60), allowNull: false },
      size: { type: DataTypes.INTEGER, allowNull: false },
      seconds: DataTypes.INTEGER
    },
    { sequelize, tableName: 'work_media' }
  )
}
