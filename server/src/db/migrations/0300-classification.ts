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

/** Drops it in place: Sequelize's removeColumn rebuilds the table on SQLite and loses its rules for deletes. */
const dropColumn = (qi: QueryInterface, table: string, column: string) => {
  const quote = (name: string) => qi.quoteIdentifier(name)
  return qi.sequelize.query(`ALTER TABLE ${quote(table)} DROP COLUMN ${quote(column)}`)
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.removeIndex('works', 'works_lcc_sort')
  await qi.removeIndex('works', 'works_ddc')
  await dropColumn(qi, 'works', 'lccSort')
  await dropColumn(qi, 'works', 'lcc')
  await dropColumn(qi, 'works', 'ddc')
}
