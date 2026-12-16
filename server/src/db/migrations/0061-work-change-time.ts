import type { QueryInterface } from 'sequelize'

// MySQL and MariaDB keep only whole seconds unless asked for more, so two changes to a book within
// a second left its change time, and with it the version in its cover address, the same.
const wholeSeconds = (qi: QueryInterface) => ['mysql', 'mariadb'].includes(qi.sequelize.getDialect())

export async function up({ context: qi }: { context: QueryInterface }) {
  if (wholeSeconds(qi)) await qi.sequelize.query('ALTER TABLE `works` MODIFY `updatedAt` DATETIME(3) NOT NULL')
}

export async function down({ context: qi }: { context: QueryInterface }) {
  if (wholeSeconds(qi)) await qi.sequelize.query('ALTER TABLE `works` MODIFY `updatedAt` DATETIME NOT NULL')
}
