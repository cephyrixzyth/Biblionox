import { existsSync } from 'node:fs'
import path from 'node:path'
import express, { type Express } from 'express'
import type { Sequelize } from 'sequelize'
import { accountRouter } from './api/account.js'
import { acquisitionRouter } from './api/acquisition.js'
import { authRouter } from './api/auth.js'
import { adminRouter } from './api/admin.js'
import { annotationsRouter } from './api/annotations.js'
import { referencesRouter } from './api/references.js'
import { audioRouter } from './api/audio.js'
import { audiobookshelfRouter } from './api/audiobookshelf.js'
import { comicsRouter } from './api/comics.js'
import { housekeepingRouter } from './api/housekeeping.js'
import { journalRouter } from './api/journal.js'
import { physicalRouter } from './api/physical.js'
import { pdfOcrRouter } from './api/pdf-ocr.js'
import { periodicalsRouter } from './api/periodicals.js'
import { readAlongRouter } from './api/readalong.js'
import { storesRouter } from './api/stores.js'
import { libraryRouter } from './api/library.js'
import { listeningRouter } from './api/listening.js'
import { metadataRouter } from './api/metadata.js'
import { trackersRouter } from './api/trackers.js'
import { shelvesRouter } from './api/shelves.js'
import { podcastsRouter } from './api/podcasts.js'
import { readingRouter } from './api/reading.js'
import { notificationsRouter } from './api/notifications.js'
import { searchRouter } from './api/search.js'
import { v2Router, type V2Services } from './api/v2.js'
import { compatRouter } from './compat/router.js'
import { APP_NAME, SOURCE_URL_ENV } from './meta.js'
import type { PdfOcrOptions } from './ocr/jobs.js'
import { mountDeviceSync } from './sync/index.js'

export interface AppOptions extends V2Services {
  /** Folder holding the built web app; served with a fallback to index.html. */
  webDir?: string
  pdfOcr?: PdfOcrOptions
}

export function createApp(sequelize: Sequelize, options: AppOptions = {}): Express {
  const app = express()
  app.disable('x-powered-by')

  app.get('/healthz', async (_req, res) => {
    try {
      await sequelize.authenticate()
      res.json({ status: 'ok', database: sequelize.getDialect() })
    } catch {
      res.status(503).json({ status: 'error', database: sequelize.getDialect() })
    }
  })

  // AGPL-3.0 section 13: every network user can get the source.
  app.get('/api/v2/about', (_req, res) => {
    res.json({
      name: APP_NAME,
      license: 'AGPL-3.0-only',
      source: process.env[SOURCE_URL_ENV] ?? null,
      // A public demo server shows its read-only account on the sign-in screen.
      demo: process.env.DEMO_LOGIN ? { username: process.env.DEMO_LOGIN.split(':')[0], password: process.env.DEMO_LOGIN.split(':').slice(1).join(':') } : null
    })
  })

  app.use('/api/v2', authRouter(), accountRouter())
  app.use('/api/v2', pdfOcrRouter(sequelize, options.queue, options.pdfOcr))
  app.use('/api/v2', audiobookshelfRouter(sequelize))
  app.use('/api/v2', adminRouter(options), housekeepingRouter(options), physicalRouter(options), annotationsRouter(), readAlongRouter(options), acquisitionRouter(options), storesRouter(options), comicsRouter(options), shelvesRouter(), journalRouter(), notificationsRouter(), searchRouter(options), readingRouter(options), podcastsRouter(options), metadataRouter(options), trackersRouter(options), listeningRouter(), audioRouter(options))
  mountDeviceSync(app, sequelize, options)
  app.use('/api/v2', v2Router(options))
  app.use('/api/v2', periodicalsRouter())
  app.use('/api/v2', referencesRouter(), libraryRouter())
  app.use(compatRouter())

  const { webDir } = options
  if (webDir && existsSync(path.join(webDir, 'index.html'))) {
    app.use(express.static(webDir, { index: false, maxAge: '1h' }))
    app.get(/^(?!\/api\/|\/healthz$).*/, (_req, res) => {
      res.sendFile(path.join(webDir, 'index.html'))
    })
  }

  return app
}
