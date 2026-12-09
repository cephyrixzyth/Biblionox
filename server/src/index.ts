import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createApp } from './app.js'
import { createSequelize } from './db/index.js'
import { migrateUp } from './db/migrate.js'
import { defineMetadataJobs } from './jobs/metadata.js'
import { JobQueue } from './jobs/queue.js'
import { initModels } from './model/index.js'
import { BUILTIN_PLUGINS } from './plugins/builtin/index.js'
import { PluginHost } from './plugins/host.js'
import { defineDeviceJobs } from './sync/jobs.js'

const sequelize = createSequelize()
await sequelize.authenticate()
initModels(sequelize)
const applied = await migrateUp(sequelize)
if (applied.length) console.log(`Applied migrations: ${applied.join(', ')}`)
const plugins = new PluginHost({
  folder: process.env.PLUGINS_DIR ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../plugins'),
  builtins: BUILTIN_PLUGINS,
  log: (id, level, message) => console.log(`[plugin ${id}] ${level}: ${message}`)
})
for (const p of await plugins.discover()) if (p.problems.length) console.warn(`Plugin ${p.id} skipped: ${p.problems.join('; ')}`)
const queue = new JobQueue({ concurrency: Number(process.env.JOB_CONCURRENCY ?? 2) })
queue.on('error', (err) => console.error('Job queue error', err))
defineMetadataJobs(queue, plugins, () => (process.env.METADATA_PROVIDERS ?? 'builtin.open-library,builtin.google-books').split(','))
defineDeviceJobs(queue)
await queue.start()

const port = Number(process.env.PORT ?? 3333)
const webDir = process.env.WEB_DIR ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist')
createApp(sequelize, { webDir, queue, plugins }).listen(port, () => {
  console.log(`Biblionox listening on port ${port} (${sequelize.getDialect()})`)
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    // Running jobs go back to the queue and continue from their last finished stage next start.
    await queue.stop()
    await plugins.close()
    await sequelize.close()
    process.exit(0)
  })
}
