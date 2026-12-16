import { DataTypes, type QueryInterface } from 'sequelize'

export async function up({ context: qi }: { context: QueryInterface }) {
  // The highest and latest price seen for a book in a shop, so a big drop can be shown as a deal.
  await qi.createTable('discovery_prices', {
    key: { type: DataTypes.STRING(255), primaryKey: true },
    currency: { type: DataTypes.STRING(3), allowNull: false },
    high: { type: DataTypes.FLOAT, allowNull: false },
    highAt: { type: DataTypes.DATE(3), allowNull: false },
    last: { type: DataTypes.FLOAT, allowNull: false },
    lastAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('discovery_prices', ['lastAt'])
  // Which home page rows a person shows, and in what order.
  await qi.addColumn('user_preferences', 'home', { type: DataTypes.TEXT, allowNull: true })
}

export async function down({ context: qi }: { context: QueryInterface }) {
  await qi.removeColumn('user_preferences', 'home')
  await qi.dropTable('discovery_prices')
}
