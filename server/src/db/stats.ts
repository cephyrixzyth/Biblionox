import type { Sequelize } from 'sequelize'

/**
 * Refreshes the statistics the database uses to choose query plans.
 *
 * SQLite has none until ANALYZE runs, and without them it can pick a plan that reads every
 * holding in a library once per book (minutes on a 50,000-book library instead of milliseconds).
 * analysis_limit keeps ANALYZE to a sample, so it takes well under a second at that size.
 * PostgreSQL's autovacuum catches up on its own, but only after a while, so a big import asks
 * for it straight away. MySQL, MariaDB and SQL Server keep their statistics current themselves.
 */
export async function refreshPlannerStats(sequelize: Sequelize): Promise<void> {
  switch (sequelize.getDialect()) {
    case 'sqlite':
      await sequelize.query('PRAGMA analysis_limit=1000')
      await sequelize.query('ANALYZE')
      break
    case 'postgres':
      await sequelize.query('ANALYZE')
      break
  }
}
