import { DataTypes, type QueryInterface } from 'sequelize'

// Trying again after a failed or stuck download: when a wanted book may next be searched for and
// how many times it has failed, and when a download last moved. Kept here so a restart forgets
// nothing and repeats nothing.
// Also which format of a book goes first: the other points at it and waits its hours.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addColumn('wanted_items', 'nextSearchAt', { type: DataTypes.DATE(3), allowNull: true })
  await qi.addColumn('wanted_items', 'failures', { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 })
  await qi.addColumn('wanted_items', 'preferId', { type: DataTypes.UUID, allowNull: true })
  await qi.addColumn('wanted_items', 'holdHours', { type: DataTypes.INTEGER, allowNull: true })
  await qi.addColumn('wanted_items', 'holdFrom', { type: DataTypes.DATE(3), allowNull: true })
  await qi.addColumn('downloads', 'progressAt', { type: DataTypes.DATE(3), allowNull: true })
  await qi.addColumn('downloads', 'seenAt', { type: DataTypes.DATE(3), allowNull: true })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.removeColumn('downloads', 'seenAt')
  await qi.removeColumn('downloads', 'progressAt')
  await qi.removeColumn('wanted_items', 'holdFrom')
  await qi.removeColumn('wanted_items', 'holdHours')
  await qi.removeColumn('wanted_items', 'preferId')
  await qi.removeColumn('wanted_items', 'failures')
  await qi.removeColumn('wanted_items', 'nextSearchAt')
}
