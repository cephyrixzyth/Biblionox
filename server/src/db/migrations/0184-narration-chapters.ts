import { DataTypes, type QueryInterface } from 'sequelize'
import { dropColumn } from '../drop-column.js'

// Which chapters a narration reads, as a JSON list of their places in the book. Empty means all
// but front matter and reference lists.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addColumn('narrations', 'chapters', { type: DataTypes.TEXT, allowNull: true })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await dropColumn(qi, 'narrations', 'chapters')
}
