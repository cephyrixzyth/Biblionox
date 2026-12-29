import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createApp } from './app.js'
import { connectDatabase } from './db/index.js'
import { migrateUp } from './db/migrate.js'
import { upgradeFromListeningRoom } from './importers/upgrade.js'
import { defineAcquisitionJobs, scheduleAcquisition, watchDownloads } from './acquisition/jobs.js'
import { defineHousekeepingJobs, scheduleDbStats } from './housekeeping/jobs.js'
import { defineBackupJobs, scheduleBackups } from './housekeeping/backup.js'
import { recoverFileMoves } from './housekeeping/rename.js'
import { defineInboxJobs } from './housekeeping/inbox.js'
import { defineMetadataJobs } from './jobs/metadata.js'
import { providerOrder } from './library/providers.js'
import { defineReadingReminders, scheduleReadingReminders } from './journal/habits.js'
import { defineLoanJobs, scheduleLoanReminders } from './physical/jobs.js'
import { JobQueue } from './jobs/queue.js'
import { defineLibraryJobs, scheduleLibraryScans } from './library/scan.js'
import { initModels } from './model/index.js'
import { BUILTIN_PLUGINS } from './plugins/builtin/index.js'
import { PluginHost } from './plugins/host.js'
import { defineDeviceJobs } from './sync/jobs.js'
import { AlignerClient } from './readalong/client.js'
import { defineReadAlongJobs } from './readalong/jobs.js'
import { defineAudioJobs } from './audio/jobs.js'
import { defineNoctifluxJobs } from './noctiflux/index.js'
import { defineStoreJobs, scheduleStoreSync } from './stores/jobs.js'
import { defineComicJobs, scheduleComicChecks } from './comics/jobs.js'
import { definePodcastSyncJob, PODCAST_SYNC_JOB } from './podcasts/accounts.js'
import { definePodcastJobs, schedulePodcastChecks } from './podcasts/jobs.js'
import { defineCatalogueJobs } from './catalogues/service.js'
import { defineConvertJobs } from './convert/save.js'
import { defineRemoteJobs, REMOTE_JOB } from './remote/service.js'
import { defineArticleJobs } from './articles/save.js'
import { defineSerialJobs, scheduleSerialChecks } from './serials/jobs.js'
import { defineNarrationJobs } from './reading/narrate.js'
import { defineGuideJobs } from './reading/guide.js'
import { configureNotifications, defineNotifyJobs, watchFailedJobs } from './notify/index.js'
import { defineSearchJobs, scheduleSearchIndex } from './search/indexer.js'
import { configuredPdfOcr, definePdfOcrJobs } from './ocr/jobs.js'
import { defineTrackerJobs, scheduleTrackerSync } from './trackers/jobs.js'
import { scheduleReferenceFeeds } from './importers/reference-schedule.js'
import { DiscoveryService } from './discovery/service.js'
import { defineDiscoveryJobs, scheduleDiscovery } from './discovery/jobs.js'

const sequelize = await connectDatabase()
initModels(sequelize)
const applied = await migrateUp(sequelize)
if (applied.length) console.log(`Applied migrations: ${applied.join(', ')}`)
await upgradeFromListeningRoom(sequelize)
const plugins = new PluginHost({
  isolate: !/^(off|false|0|no)$/i.test(process.env.PLUGIN_ISOLATION ?? ''),
  folder: process.env.PLUGINS_DIR ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../plugins'),
  builtins: BUILTIN_PLUGINS,
  log: (id, level, message) => console.log(`[plugin ${id}] ${level}: ${message}`)
})
for (const p of await plugins.discover()) if (p.problems.length) console.warn(`Plugin ${p.id} skipped: ${p.problems.join('; ')}`)
const queue = new JobQueue({ concurrency: Number(process.env.JOB_CONCURRENCY ?? 2) })
queue.on('error', (err) => console.error('Job queue error', err))
defineMetadataJobs(queue, plugins, providerOrder)
defineInboxJobs(queue, plugins, providerOrder)
defineHousekeepingJobs(queue)
defineBackupJobs(queue, sequelize)
defineLibraryJobs(queue, sequelize)
defineAudioJobs(queue, sequelize)
defineNoctifluxJobs(queue, sequelize)
defineLoanJobs(queue, plugins)
defineReadingReminders(queue, plugins)
defineDeviceJobs(queue)
const aligner = AlignerClient.fromEnv()
defineReadAlongJobs(queue, aligner)
defineAcquisitionJobs(queue, sequelize, plugins, providerOrder)
defineStoreJobs(queue, sequelize, plugins)
defineComicJobs(queue, sequelize, plugins)
definePodcastJobs(queue, sequelize, plugins)
definePodcastSyncJob(queue, sequelize)
defineArticleJobs(queue, sequelize)
defineCatalogueJobs(queue, sequelize)
defineConvertJobs(queue, sequelize)
defineRemoteJobs(queue)
defineSerialJobs(queue, sequelize)
defineNarrationJobs(queue, sequelize)
defineGuideJobs(queue)
defineNotifyJobs(queue)
defineSearchJobs(queue, sequelize)
const pdfOcr = configuredPdfOcr()
definePdfOcrJobs(queue, sequelize, pdfOcr)
configureNotifications({ queue, host: plugins })
watchFailedJobs(queue)
defineTrackerJobs(queue, plugins)
const discovery = new DiscoveryService(plugins)
defineDiscoveryJobs(queue, sequelize, discovery)
// A rename or inbox accept the last run stopped in the middle of is put back before any job touches files.
const recovered = await recoverFileMoves().catch((err) => {
  console.error('Could not put back file moves the last run left half done', err)
  return 0
})
if (recovered) console.log(`Put back ${recovered} file action${recovered === 1 ? '' : 's'} the last run left half done`)
await queue.start()
await scheduleLoanReminders(queue)
await scheduleReadingReminders(queue)
await scheduleDbStats(queue)
await scheduleBackups(queue)
await scheduleLibraryScans(queue)
await scheduleAcquisition(queue)
await scheduleStoreSync(queue)
await scheduleComicChecks(queue)
await schedulePodcastChecks(queue)
await queue.schedule(PODCAST_SYNC_JOB, 5 * 60_000)
await queue.schedule(REMOTE_JOB, 4 * 60_000)
await scheduleSerialChecks(queue)
await scheduleSearchIndex(queue)
await scheduleTrackerSync(queue)
await scheduleDiscovery(queue)
const stopWatching = watchDownloads(queue)
const stopReferenceFeeds = scheduleReferenceFeeds()

const port = Number(process.env.PORT ?? 3333)
const webDir = process.env.WEB_DIR ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist')
const server = createApp(sequelize, { webDir, queue, plugins, aligner, pdfOcr, discovery }).listen(port, (err?: Error) => {
  // The port is taken or not allowed: say so and stop, rather than run jobs nobody can reach.
  if (err) {
    console.error(`Could not listen on port ${port}: ${err.message}`)
    process.exit(1)
  }
  console.log(`Biblionox listening on port ${port} (${sequelize.getDialect()})`)
})

// One failed promise nobody was waiting for (a job's status write while the database blinks,
// say) is logged; it doesn't take the server and everyone's playback down with it.
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled rejection', reason)
})

let stopping = false
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    // A second signal means "now".
    if (stopping) process.exit(1)
    stopping = true
    // If something hangs, leave before the container runtime kills the process mid-write.
    setTimeout(() => process.exit(1), 25_000).unref()
    try {
      // No new requests; streams in progress are cut so the port closes promptly.
      server.close()
      server.closeAllConnections()
      // Running jobs go back to the queue and continue from their last finished stage next start.
      stopWatching()
      await stopReferenceFeeds()
      await queue.stop()
      await plugins.close()
      await sequelize.close()
    } catch (err) {
      console.error('Error while stopping', err)
      process.exit(1)
    }
    process.exit(0)
  })
}
