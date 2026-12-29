import { DataTypes, Model, type Sequelize } from 'sequelize'
import { uuidKey } from './columns.js'

/* eslint-disable @typescript-eslint/no-explicit-any */
export class FamilyLimit extends Model<any, any> {}
export class Sticker extends Model<any, any> {}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Called from initModels. */
export function initFamilyModels(sequelize: Sequelize) {
  FamilyLimit.init(
    {
      userId: { type: DataTypes.UUID, primaryKey: true },
      dailyMinutes: DataTypes.INTEGER,
      quietFrom: DataTypes.STRING(5),
      quietTo: DataTypes.STRING(5),
      tz: { type: DataTypes.STRING(64), allowNull: false },
      createdAt: DataTypes.DATE(3),
      updatedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'family_limits' }
  )
  Sticker.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      givenBy: { type: DataTypes.STRING(100), allowNull: false },
      picture: { type: DataTypes.STRING(16), allowNull: false },
      note: DataTypes.STRING(200),
      seen: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      createdAt: DataTypes.DATE(3),
      updatedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'stickers' }
  )
}
