import { DataTypes, type QueryInterface } from 'sequelize'

// A shelf in the order its owner gave it. Books without a place of their own come after those with one.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addColumn('reading_shelf_items', 'position', { type: DataTypes.INTEGER, allowNull: true })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.removeColumn('reading_shelf_items', 'position')
}
