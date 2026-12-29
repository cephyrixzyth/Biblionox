import { DataTypes, type QueryInterface } from 'sequelize'
import { dropColumn } from '../drop-column.js'

// Whether the passages someone marks may be seen by others here. Apart from sharing their reading, and off until chosen.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addColumn('social_profiles', 'shareHighlights', { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await dropColumn(qi, 'social_profiles', 'shareHighlights')
}
