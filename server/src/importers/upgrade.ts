import { existsSync } from 'node:fs'
import type { Sequelize } from 'sequelize'
import { readDbConfig } from '../db/config.js'
import { refreshPlannerStats } from '../db/stats.js'
import { Setting } from '../model/index.js'
import { importListeningRoom } from './listening-room.js'

const DONE = 'upgrade.listening-room'

/**
 * In-place upgrade: when LISTENING_ROOM_DB points at a Listening Room database, its libraries,
 * accounts and progress are brought over on the first start, after a backup of a SQLite
 * Biblionox database. It runs once; later starts only say that it already ran.
 */
export async function upgradeFromListeningRoom(sequelize: Sequelize, sourcePath = process.env.LISTENING_ROOM_DB): Promise<void> {
  if (!sourcePath) return
  const done = await Setting.findByPk(DONE)
  if (done) {
    console.log(`Listening Room upgrade already done (${done.get('value')}); LISTENING_ROOM_DB can be removed.`)
    return
  }
  if (!existsSync(sourcePath)) {
    console.error(`LISTENING_ROOM_DB is set, but ${sourcePath} doesn't exist. Is the old config folder mounted?`)
    return
  }
  const config = readDbConfig()
  console.log(`Upgrading from Listening Room: reading ${sourcePath}`)
  const report = await importListeningRoom(sequelize, {
    sourcePath,
    dryRun: false,
    backupOf: config.dialect === 'sqlite' && config.storage && config.storage !== ':memory:' ? config.storage : undefined
  })
  await refreshPlannerStats(sequelize)
  await Setting.upsert({ key: DONE, value: new Date().toISOString() })
  if (report.backup) console.log(`Backup of the database before the upgrade: ${report.backup}`)
  console.log(`Upgrade finished: ${report.libraries} libraries, ${report.users} accounts, ${report.works} books, ${report.progress} progress entries.`)
  for (const s of report.skipped) console.log(`  Skipped ${s.kind} ${s.id}: ${s.reason}`)
}
