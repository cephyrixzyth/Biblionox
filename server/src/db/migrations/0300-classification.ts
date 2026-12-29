import { DataTypes, type QueryInterface } from 'sequelize'

// Where a book stands in a library: its Dewey number and its Library of Congress call number, with
// a form of the latter that sorts as text the way the shelves do.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addColumn('works', 'ddc', { type: DataTypes.STRING(24), allowNull: true })
  await qi.addColumn('works', 'lcc', { type: DataTypes.STRING(60), allowNull: true })
  await qi.addColumn('works', 'lccSort', { type: DataTypes.STRING(80), allowNull: true })
  await qi.addIndex('works', ['ddc'], { name: 'works_ddc' })
  await qi.addIndex('works', ['lccSort'], { name: 'works_lcc_sort' })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.removeIndex('works', 'works_lcc_sort')
  await qi.removeIndex('works', 'works_ddc')
  await qi.removeColumn('works', 'lccSort')
  await qi.removeColumn('works', 'lcc')
  await qi.removeColumn('works', 'ddc')
}
