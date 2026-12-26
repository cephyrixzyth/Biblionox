import { DataTypes, type QueryInterface } from 'sequelize'

// How a person has arranged the web app's pages, and the layouts they saved, as JSON.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addColumn('user_preferences', 'layouts', { type: DataTypes.TEXT, allowNull: true })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.removeColumn('user_preferences', 'layouts')
}
