import { DataTypes, type QueryInterface } from 'sequelize'

// Which parts of the first-run walkthrough a person has seen or skipped, as JSON, so it is offered
// once per person and not once per browser.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addColumn('user_preferences', 'tour', { type: DataTypes.TEXT, allowNull: true })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.removeColumn('user_preferences', 'tour')
}
