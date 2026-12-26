import { DataTypes, type QueryInterface } from 'sequelize'

// What a follow found and set aside instead of wanting: summaries, box sets, adaptations, other
// languages and second listings, each with its reason, as JSON.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addColumn('follows', 'others', { type: DataTypes.TEXT, allowNull: true })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.removeColumn('follows', 'others')
}
