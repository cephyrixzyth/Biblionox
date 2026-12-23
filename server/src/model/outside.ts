import { DataTypes, Model, type Sequelize } from 'sequelize'

/* eslint-disable @typescript-eslint/no-explicit-any */
/** A whole-number id given to a row for apps that can't use the real one. */
export class OutsideId extends Model<any, any> {}
/* eslint-enable @typescript-eslint/no-explicit-any */

export function initOutsideModels(sequelize: Sequelize) {
  OutsideId.init(
    {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      kind: { type: DataTypes.STRING(20), allowNull: false },
      targetId: { type: DataTypes.STRING(64), allowNull: false }
    },
    { sequelize, tableName: 'outside_ids', timestamps: false }
  )
}
