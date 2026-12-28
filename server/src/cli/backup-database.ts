// Writes everything in the database the DB_* settings (or DATABASE_URL) point at into a new SQLite
// file. The server runs this for its backups when it doesn't use SQLite itself.
//
// Usage: node server/dist/cli/backup-database.js <new file>
// The library can stay in use: the database is only read, as it was at one moment.
import { existsSync } from 'node:fs'
import { copyDatabase, dropDangling, withSnapshot } from '../db/copy.js'
import { createSequelize } from '../db/index.js'
import { initModels } from '../model/index.js'

const file = process.argv[2]
if (!file || existsSync(file)) {
  console.error(file ? `There is already a file at ${file}` : 'Usage: backup-database <new file>')
  process.exit(2)
}
const source = createSequelize()
const target = createSequelize({ dialect: 'sqlite', storage: file })
initModels(target)
try {
  // A backup that is cut short is thrown away, so nothing has to be safe on disk before the end.
  await target.query('PRAGMA synchronous = OFF')
  const { exact, ...report } = await withSnapshot(source, async (transaction, exact) => {
    if (!exact) await target.query('PRAGMA foreign_keys = OFF')
    return { exact, ...(await copyDatabase(source, target, { transaction, repeats: !exact })) }
  })
  if (!exact) await dropDangling(target)
  console.log(`Copied ${report.rows} rows in ${report.tables} tables`)
} catch (err) {
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = 1
} finally {
  await source.close()
  await target.close()
}
