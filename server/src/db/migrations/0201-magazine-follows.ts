import { DataTypes, type QueryInterface } from 'sequelize'

// A followed magazine that comes out more than once a month: its issues are told apart by day.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addColumn('follows', 'weekly', { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.removeColumn('follows', 'weekly')
}
