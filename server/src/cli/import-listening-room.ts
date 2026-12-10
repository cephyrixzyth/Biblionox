// Usage: node server/dist/cli/import-listening-room.js <path to Listening Room database> [--dry-run]
// Uses the same DB_* settings as the server. Without --dry-run, a SQLite target is backed up first.
import { createSequelize, readDbConfig } from '../db/index.js'
import { migrateUp } from '../db/migrate.js'
import { refreshPlannerStats } from '../db/stats.js'
import { importListeningRoom } from '../importers/listening-room.js'
import { initModels } from '../model/index.js'

const args = process.argv.slice(2)
const sourcePath = args.find((a) => !a.startsWith('--'))
const dryRun = args.includes('--dry-run')
if (!sourcePath) {
  console.error('Usage: import-listening-room <database file> [--dry-run]')
  process.exit(2)
}

const config = readDbConfig()
const sequelize = createSequelize(config)
initModels(sequelize)
await migrateUp(sequelize)
const report = await importListeningRoom(sequelize, {
  sourcePath,
  dryRun,
  backupOf: config.dialect === 'sqlite' && config.storage !== ':memory:' ? config.storage : undefined
})
if (!dryRun) await refreshPlannerStats(sequelize)
await sequelize.close()

console.log(dryRun ? 'Dry run: nothing was written.' : 'Import finished.')
if (report.backup) console.log(`Backup of the previous database: ${report.backup}`)
console.log(
  `Libraries ${report.libraries}, users ${report.users}, works ${report.works}, editions ${report.editions}, files ${report.files}, progress entries ${report.progress}, already imported ${report.alreadyImported}`
)
if (report.skipped.length) {
  console.log(`Skipped ${report.skipped.length}:`)
  for (const s of report.skipped) console.log(`  ${s.kind} ${s.id}: ${s.reason}`)
}
if (!config.storage && !dryRun) console.log('Back up your server database yourself before importing into it.')
