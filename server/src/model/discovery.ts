import { DataTypes, Model, type Sequelize } from 'sequelize'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class DiscoveryPrice extends Model<any, any> {}

/** Called from initModels. */
export function initDiscoveryModels(sequelize: Sequelize) {
  DiscoveryPrice.init(
    {
      key: { type: DataTypes.STRING(255), primaryKey: true },
      currency: { type: DataTypes.STRING(3), allowNull: false },
      high: { type: DataTypes.FLOAT, allowNull: false },
      highAt: { type: DataTypes.DATE(3), allowNull: false },
      last: { type: DataTypes.FLOAT, allowNull: false },
      lastAt: { type: DataTypes.DATE(3), allowNull: false }
    },
    { sequelize, tableName: 'discovery_prices', timestamps: false }
  )
}
