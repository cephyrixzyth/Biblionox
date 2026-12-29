import { activityLog } from './activity/log.js'
import { feedsRouter, publicFeedsRouter } from './sharing/feeds.js'
import { publicShareRouter, shareLinksRouter } from './sharing/links.js'
import { existsSync } from 'node:fs'
import path from 'node:path'
import express, { type Express, type NextFunction, type Request, type Response } from 'express'
import type { Sequelize } from 'sequelize'
import { translateErrors } from './i18n/errors.js'
import { accountRouter } from './api/account.js'
import { acquisitionRouter } from './api/acquisition.js'
import { authRouter } from './api/auth.js'
import { browseRouter } from './api/browse.js'
import { adminRouter } from './api/admin.js'
import { annotationsRouter } from './api/annotations.js'
import { referencesRouter } from './api/references.js'
import { audioRouter } from './api/audio.js'
import { metricsRouter } from './api/metrics.js'
import { noctifluxRouter } from './api/noctiflux.js'
import { audiobookshelfRouter } from './api/audiobookshelf.js'
import { comicsRouter } from './api/comics.js'
import { comicReaderRouter } from './api/comic-reader.js'
import { backupsRouter } from './api/backups.js'
import { uploadsRouter } from './api/uploads.js'
import { authorsRouter } from './api/authors.js'
import { libraryBooksRouter } from './api/library-books.js'
import { workMediaRouter } from './api/work-media.js'
import { workPartsRouter } from './api/work-parts.js'
import { familyRouter } from './api/family.js'
import { housekeepingRouter } from './api/housekeeping.js'
import { journalRouter } from './api/journal.js'
import { challengesRouter } from './api/challenges.js'
import { socialRouter } from './api/social.js'
import { physicalRouter } from './api/physical.js'
import { pdfOcrRouter } from './api/pdf-ocr.js'
import { periodicalsRouter } from './api/periodicals.js'
import { readAlongRouter } from './api/readalong.js'
import { storesRouter } from './api/stores.js'
import { libraryRouter } from './api/library.js'
import { listeningRouter } from './api/listening.js'
import { livePlayersRouter } from './api/live-players.js'
import { pronunciationsRouter } from './api/pronunciations.js'
import { metadataRouter } from './api/metadata.js'
import { trackersRouter } from './api/trackers.js'
import { shelvesRouter } from './api/shelves.js'
import { podcastsRouter } from './api/podcasts.js'
import { readingRouter } from './api/reading.js'
import { guideRouter } from './api/guide.js'
import { notificationsRouter } from './api/notifications.js'
import { searchRouter } from './api/search.js'
import { selectionRouter } from './api/selection.js'
import { discoveryRouter } from './api/discovery.js'
import { DiscoveryService } from './discovery/service.js'
import { webRouter } from './api/web.js'
import { cataloguesRouter } from './api/catalogues.js'
import { convertRouter } from './api/convert.js'
import { remoteRouter } from './api/remote.js'
import { v2Router, type V2Services } from './api/v2.js'
import { openApi } from './api/openapi.js'
import { publicUrl } from './api/util.js'
import { compatRouter } from './compat/router.js'
import { APP_NAME, SOURCE_URL_ENV } from './meta.js'
import type { PdfOcrOptions } from './ocr/jobs.js'
import { mountDeviceSync } from './sync/index.js'
import { mountOutsideAccess } from './outside/index.js'

export interface AppOptions extends V2Services {
  /** Folder holding the built web app; served with a fallback to index.html. */
  webDir?: string
  pdfOcr?: PdfOcrOptions
  /** Deals and free books for Home; made from the plugin host when not given. */
  discovery?: DiscoveryService
}

export function createApp(sequelize: Sequelize, options: AppOptions = {}): Express {
  const app = express()
  app.disable('x-powered-by')
  // Behind a reverse proxy, the visitor's address comes from X-Forwarded-For. Only believed when
  // the admin says how many proxies sit in front (or names them), since anyone can send that header.
  const trustProxy = process.env.TRUST_PROXY?.trim()
  if (trustProxy) app.set('trust proxy', /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy === 'true' ? true : trustProxy)

  app.use((_req, res, next) => {
    // Files are what their Content-Type says, pages aren't framed by other sites, and addresses
    // (which can carry a media token) aren't passed on to other sites.
    res.setHeader('X-Content-Type-Options', 'nosniff')
    if (process.env.ALLOW_FRAMING !== 'on') res.setHeader('X-Frame-Options', 'SAMEORIGIN')
    res.setHeader('Referrer-Policy', 'same-origin')
    next()
  })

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

  app.use(publicFeedsRouter())
  app.use(metricsRouter(() => sequelize.getDialect()))
  app.use('/api/v2', translateErrors)
  app.use('/api/v2', activityLog)
  app.use('/api/v2', publicShareRouter(), shareLinksRouter())
  app.use('/api/v2', authRouter(), accountRouter(), feedsRouter())
  // Before everything that hands out a book's files.
  app.use('/api/v2', familyRouter())
  app.use('/api/v2', pdfOcrRouter(sequelize, options.queue, options.pdfOcr))
  app.use('/api/v2', audiobookshelfRouter(sequelize))
  app.use('/api/v2', adminRouter(options), backupsRouter(options), uploadsRouter(options), housekeepingRouter(options), authorsRouter(options), workPartsRouter(), libraryBooksRouter(), workMediaRouter(), physicalRouter(options), annotationsRouter(), readAlongRouter(options), acquisitionRouter(options), storesRouter(options), comicsRouter(options), comicReaderRouter(options), shelvesRouter(), selectionRouter(options), browseRouter(options), journalRouter(), challengesRouter(), socialRouter(), notificationsRouter(), searchRouter(options), readingRouter(options), guideRouter(options), podcastsRouter(options), metadataRouter(options), trackersRouter(options), livePlayersRouter(), listeningRouter(), pronunciationsRouter(), audioRouter(options))
  // The API described as OpenAPI, read from the route table (built once, on first request).
  let spec: ReturnType<typeof openApi> | null = null
  app.get('/api/v2/openapi.json', (req, res) => {
    spec ??= openApi(app)
    res.json({ ...spec, servers: [{ url: `${publicUrl(req)}` }] })
  })
  mountDeviceSync(app, sequelize, options)
  mountOutsideAccess(app, options)
  const discovery = options.discovery ?? (options.plugins ? new DiscoveryService(options.plugins) : undefined)
  app.use('/api/v2', webRouter({ sequelize, queue: options.queue }), cataloguesRouter({ sequelize, queue: options.queue }), convertRouter({ queue: options.queue }), remoteRouter({ queue: options.queue }))
  app.use('/api/v2', noctifluxRouter({ sequelize, queue: options.queue }))
  app.use('/api/v2', discoveryRouter({ sequelize, queue: options.queue, discovery, plugins: options.plugins }))
  app.use('/api/v2', v2Router(options))
  app.use('/api/v2', periodicalsRouter())
  app.use('/api/v2', referencesRouter(), libraryRouter())
  app.use(compatRouter())

  // An address under /api that nothing answered: say so in the API's own format, not a web page.
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' })
  })

  const { webDir } = options
  if (webDir && existsSync(path.join(webDir, 'index.html'))) {
    // The web app only runs its own scripts and only talks to this server. Covers and audio may
    // come from other hosts (podcasts, comic sources); books are shown from blob: addresses and
    // inherit this policy, so a script inside a book never runs.
    const policy = contentSecurityPolicy(process.env)
    if (policy) {
      app.use((req, res, next) => {
        if (!req.path.startsWith('/api/')) res.setHeader('Content-Security-Policy', policy)
        next()
      })
    }
    app.use(express.static(webDir, { index: false, maxAge: '1h' }))
    app.get(/^(?!\/api\/|\/healthz$).*/, (_req, res) => {
      // From the folder, so that a dot in the path to it (an install under ~/.apps) isn't refused.
      res.sendFile('index.html', { root: path.resolve(webDir) })
    })
  }

  // Last stop for errors nothing else answered (a body that isn't JSON, a body too large, a
  // failed sign-in check). Without it the default page prints a stack trace outside production.
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err)
    const e = err as { status?: number; statusCode?: number; type?: string }
    const status = e.status ?? e.statusCode
    if (status === 413) return void res.status(413).json({ error: 'That is too large to send' })
    if (status && status >= 400 && status < 500) return void res.status(status).json({ error: e.type === 'entity.parse.failed' ? 'The request body is not valid JSON' : 'Bad request' })
    console.error(`${req.method} ${req.path} failed`, err)
    res.status(500).json({ error: 'Something went wrong on the server' })
  })

  return app
}

/**
 * The Content-Security-Policy sent with the web app. `CONTENT_SECURITY_POLICY=off` sends none
 * (for a proxy that sets its own); any other value is sent as written.
 */
export function contentSecurityPolicy(env: NodeJS.ProcessEnv = process.env): string | null {
  const own = env.CONTENT_SECURITY_POLICY?.trim()
  if (own && /^(off|none|false|0)$/i.test(own)) return null
  if (own) return own
  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline' blob:",
    "img-src 'self' data: blob: https: http:",
    "media-src 'self' blob: https: http:",
    "font-src 'self' data: blob:",
    "connect-src 'self' blob: data:",
    "frame-src 'self' blob:",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    ...(env.ALLOW_FRAMING === 'on' ? [] : ["frame-ancestors 'self'"]),
  ].join('; ')
}
