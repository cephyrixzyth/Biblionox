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
 * Kobo sync got slower with it, so it is left alone. SQL Server is meant to update its statistics
 * before the query that needs them, but after a big import on a busy server it can leave the
 * indexes made while the tables were empty with none at all. It then guesses that one book has
 * hundreds of authors and series and reads whole tables to open a single book page (200 ms instead
 * of 2). So the statistics are rebuilt here, and plans made from the guesses are thrown away.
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
    case 'mssql': {
      const [rows] = await sequelize.query(
        "SELECT s.name AS [schema], t.name AS name FROM sys.tables t JOIN sys.schemas s ON s.schema_id = t.schema_id WHERE t.is_ms_shipped = 0"
      )
      for (const r of rows as { schema: string; name: string }[]) {
        const table = `[${r.schema.replace(/]/g, ']]')}].[${r.name.replace(/]/g, ']]')}]`
        await sequelize.query(`UPDATE STATISTICS ${table}`)
        await sequelize.query('EXEC sp_recompile :table', { replacements: { table } })
      }
      break
    }
  }
}
