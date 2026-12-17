import { DataTypes, type QueryInterface } from 'sequelize'

// "Want it in print": a person's wishlist of books to buy as physical copies.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addColumn('work_user_states', 'wantPrint', { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false })
  await qi.addColumn('work_user_states', 'wantPrintAt', { type: DataTypes.DATE(3), allowNull: true })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.removeColumn('work_user_states', 'wantPrintAt')
  await qi.removeColumn('work_user_states', 'wantPrint')
}
