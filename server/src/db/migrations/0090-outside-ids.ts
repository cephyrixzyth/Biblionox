import { DataTypes, type QueryInterface } from 'sequelize'

// Some outside apps only understand whole-number ids. Each book, author or other row such an app
// is shown gets a number here the first time it is listed, and keeps it.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('outside_ids', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
    kind: { type: DataTypes.STRING(20), allowNull: false },
    targetId: { type: DataTypes.STRING(64), allowNull: false }
  })
  await qi.addIndex('outside_ids', ['kind', 'targetId'], { unique: true })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('outside_ids')
}
