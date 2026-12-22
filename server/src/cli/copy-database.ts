// Moves a whole library from one database to another, for example from the built-in SQLite file
// to a PostgreSQL, MySQL, MariaDB or SQL Server you run yourself.
//
// Usage: node server/dist/cli/copy-database.js <from>
//   <from> is the database to copy from: the path of a SQLite file, or an address such as
//   postgres://user:password@host:5432/biblionox
// It copies into the database the DB_* settings (or DATABASE_URL) point at, which must be empty.
// Stop the server first. The database copied from is only read.
import { existsSync } from 'node:fs'
import { copyDatabase } from '../db/copy.js'
import { connectDatabase, createSequelize, readDbConfig } from '../db/index.js'
import { refreshPlannerStats } from '../db/stats.js'
import { initModels } from '../model/index.js'

const from = process.argv[2]
if (!from) {
  console.error('Usage: copy-database <SQLite file, or database address to copy from>')
  process.exit(2)
}
const sourceConfig = /^[a-z]+:\/\//i.test(from) ? readDbConfig({ DATABASE_URL: from }) : readDbConfig({ DB_DIALECT: 'sqlite', DB_STORAGE: from })
if (sourceConfig.dialect === 'sqlite' && !existsSync(sourceConfig.storage ?? '')) {
  console.error(`There is no file at ${from}`)
  process.exit(2)
}
const targetConfig = readDbConfig()
if (targetConfig.dialect === 'sqlite' && targetConfig.storage === ':memory:') {
  console.error('Say where to copy to with DB_DIALECT and the other DB_ settings, or DATABASE_URL.')
  process.exit(2)
}

const source = createSequelize(sourceConfig)
// Waits for the new database server and makes the database on it when it isn't there yet.
const target = await connectDatabase(targetConfig)
initModels(target)
try {
  const report = await copyDatabase(source, target, { log: (line) => console.log(`  ${line}`) })
  await refreshPlannerStats(target)
  console.log(`Copied ${report.rows} rows in ${report.tables} tables. Nothing was changed in the database copied from.`)
  console.log('Now start the server with the same DB_ settings. Keep SECRETS_KEY the same, or saved passwords for download clients and stores cannot be read.')
} catch (err) {
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = 1
} finally {
  await source.close()
  await target.close()
}
