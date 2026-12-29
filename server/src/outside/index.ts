import type { Express } from 'express'
import type { V2Services } from '../api/v2.js'
import { assistantRouter } from './assistant.js'
import { assistantSignInRouter, mountAssistantSignIn } from './assistant-sign-in.js'
import { bookManagerRouter } from './book-manager.js'
import { comicServerRouter } from './comic-server.js'
import { podcastAppsRouter } from './podcast-apps.js'

/**
 * Ways in for apps and tools made for other servers. Each has its own address prefix, signs in
 * with the same accounts and API keys as the rest of the app, and can be turned off in Admin.
 */
export function mountOutsideAccess(app: Express, services: V2Services) {
  app.use('/komga', comicServerRouter()) // leak-scan:allow
  // One book manager per format, as people run them. The longer prefixes come first.
  app.use('/arr/audiobooks', bookManagerRouter('audiobook', services))
  app.use('/arr/comics', bookManagerRouter('comic', services))
  app.use('/arr', bookManagerRouter('ebook', services))
  app.use('/mcp', assistantRouter())
  // Podcast apps look for these at the server's own address.
  app.use(podcastAppsRouter(services))
  // Sign-in for assistants that can't be given an API key.
  mountAssistantSignIn(app)
  app.use('/api/v2', assistantSignInRouter())
}
