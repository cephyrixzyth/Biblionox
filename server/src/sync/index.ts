import type { Express } from 'express'
import type { Sequelize } from 'sequelize'
import type { JobQueue } from '../jobs/queue.js'
import { devicesRouter } from './api.js'
import { koboRouter } from './kobo/router.js'
import { koreaderApiRouter } from './koreader-api.js'
import { kosyncRouter } from './kosync.js'
import { opdsRouter } from './opds.js'

/** Device sync: KOReader sync, Kobo sync, OPDS catalogues and the device API. */
export function mountDeviceSync(app: Express, sequelize: Sequelize, services: { queue?: JobQueue }) {
  app.use('/api/v2/koreader', koreaderApiRouter())
  app.use('/api/v2', devicesRouter(services))
  app.use('/kosync', kosyncRouter(services))
  const opds = opdsRouter(sequelize)
  app.use('/opds/t/:deviceToken', opds)
  app.use('/opds', opds)
  app.use('/kobo/:deviceToken', koboRouter(sequelize))
}
