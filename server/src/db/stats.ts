import type { Sequelize } from 'sequelize'

/**
 * Refreshes the statistics the database uses to choose query plans.
 *
 * SQLite has none until ANALYZE runs, and without them it can pick a plan that reads every
 * holding in a library once per book (minutes on a 50,000-book library instead of milliseconds).
 * analysis_limit keeps ANALYZE to a sample, so it takes well under a second at that size.
 * PostgreSQL's autovacuum catches up on its own, but only after a while, so a big import asks
 * for it straight away. MySQL recounts in the background only after a tenth of a table has
 * changed, and may not have caught up when the first pages are asked for: with the counts of a
 * nearly empty library, an OPDS search on 50,000 books took minutes. ANALYZE TABLE samples a few
 * pages per index, so it is quick. MariaDB plans well without it, and its plans for OPDS search and
 * Kobo sync got slower with it, so it is left alone. SQL Server updates its statistics before the
 * query that needs them.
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
    case 'mysql': {
      const [rows] = await sequelize.query(
        "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'"
      )
      const q = (n: string) => sequelize.getQueryInterface().quoteIdentifier(n)
      const names = (rows as { name: string }[]).map((r) => q(r.name))
      // A few tables per statement keeps each one short.
      for (let i = 0; i < names.length; i += 20) await sequelize.query(`ANALYZE TABLE ${names.slice(i, i + 20).join(', ')}`)
      break
    }
  }
}
