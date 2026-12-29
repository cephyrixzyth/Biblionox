import { DataTypes, type QueryInterface } from 'sequelize'
import { dropColumn } from '../drop-column.js'

// Challenges taken on together: each person has a card of their own, joined by the id of the first.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addColumn('challenges', 'openToOthers', { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false })
  await qi.addColumn('challenges', 'groupId', { type: DataTypes.UUID, allowNull: true })
  await qi.addIndex('challenges', ['groupId'], { name: 'challenges_group' })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.removeIndex('challenges', 'challenges_group')
  await dropColumn(qi, 'challenges', 'groupId')
  await dropColumn(qi, 'challenges', 'openToOthers')
}
