import { DataTypes, type QueryInterface } from 'sequelize'

// How a sitting felt, one word of journal/sitting.ts.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addColumn('reading_sessions', 'mood', { type: DataTypes.STRING(16), allowNull: true })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.removeColumn('reading_sessions', 'mood')
}
