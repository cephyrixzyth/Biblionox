import { DataTypes, type QueryInterface } from 'sequelize'
import { dropColumn } from '../drop-column.js'

// Why a book was put down (or anything else about one read), the span a goal covers, and the day
// someone wants a book finished by. A goal without a period keeps the one it always had: a year
// for books, a day for minutes.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addColumn('reads', 'note', { type: DataTypes.TEXT, allowNull: true })
  await qi.addColumn('reading_goals', 'period', { type: DataTypes.STRING(8), allowNull: true })
  await qi.addColumn('work_user_states', 'finishBy', { type: DataTypes.STRING(10), allowNull: true })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await dropColumn(qi, 'work_user_states', 'finishBy')
  await dropColumn(qi, 'reading_goals', 'period')
  await dropColumn(qi, 'reads', 'note')
}
