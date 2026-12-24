import { DataTypes, type QueryInterface } from 'sequelize'

// What the scan read from inside a book file (an EPUB's own details, a comic's ComicInfo.xml) and the
// file's change time then, so each file is opened once and again only after it changes on disk.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addColumn('files', 'detailsMtime', { type: DataTypes.DATE(3), allowNull: true })
  await qi.addColumn('files', 'details', { type: DataTypes.TEXT, allowNull: true })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  for (const column of ['details', 'detailsMtime']) {
    // On SQLite, removeColumn rebuilds the whole table and the copy loses the rule that a file
    // goes when its copy of the book does. Dropping the column in place keeps the table as it is.
    if (qi.sequelize.getDialect() === 'sqlite') await qi.sequelize.query(`ALTER TABLE \`files\` DROP COLUMN \`${column}\``)
    else await qi.removeColumn('files', column)
  }
}
