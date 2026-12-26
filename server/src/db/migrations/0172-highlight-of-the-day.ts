import { DataTypes, type QueryInterface } from 'sequelize'
import { dropColumn } from '../drop-column.js'

// A highlight someone asked not to be shown again as the day's highlight on Home.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addColumn('annotations', 'skipDaily', { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await dropColumn(qi, 'annotations', 'skipDaily')
}
