import type { QueryInterface } from 'sequelize'

/**
 * Takes a column out again, for undoing a migration. On SQLite, removeColumn rebuilds the whole
 * table and the copy loses its rules, such as rows going when the book they belong to does.
 * Dropping the column in place keeps the table as it is.
 */
export async function dropColumn(qi: QueryInterface, table: string, column: string): Promise<void> {
  if (qi.sequelize.getDialect() === 'sqlite') await qi.sequelize.query(`ALTER TABLE \`${table}\` DROP COLUMN \`${column}\``)
  else await qi.removeColumn(table, column)
}
