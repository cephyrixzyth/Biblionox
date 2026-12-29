import express, { type NextFunction, type Request, type Response, type Router } from 'express'
import type { Sequelize } from 'sequelize'
import type { V2Services } from '../api/v2.js'
import { publicUrl, wrap } from '../api/util.js'
import { readTicket, signTicket } from '../auth/index.js'
import { Podcast, PodcastApp, User } from '../model/index.js'
import { applyEpisodeActions, applyFeedChanges, episodeActions, feedChanges, followedShows } from '../podcasts/exchange.js'
import { buildOpml, parseOpml } from '../podcasts/opml.js'
import { outsideAuth } from './auth.js'
import { outsideSettings } from './settings.js'

// Podcast apps that keep in step through a sync server: the server speaks the two protocols they
// know, the older one with devices and a session cookie, and the simpler one that came with
// Nextcloud. Every app someone connects shares the one set of shows they follow here.

const COOKIE = 'sessionid'
const SESSION_SEC = 3600
const DEVICE_TYPES = ['desktop', 'laptop', 'mobile', 'server', 'other']

const uid = (req: Request) => req.user!.get('id') as string
const now = () => Math.floor(Date.now() / 1000)
/** `since` is in seconds; what changed within that very second is sent again rather than missed. */
const sinceOf = (req: Request) => {
  const n = Number(req.query.since)
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000) : null
}

async function fromCookie(req: Request): Promise<{ user: User; readOnly: boolean } | null> {
  const value = (req.headers.cookie ?? '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1)
  const claims = value ? await readTicket(value, 'podcast-app') : null
  const user = claims ? await User.findByPk(claims.sub as string) : null
  return user && !user.get('disabled') ? { user, readOnly: claims!.ro === true } : null
}

/** Some apps send their password only a few times and count on the cookie after that. */
async function startSession(req: Request, res: Response) {
  const ticket = await signTicket({ sub: uid(req), purpose: 'podcast-app', ro: !!req.apiKey?.get('readOnly') }, SESSION_SEC)
  res.cookie(COOKIE, ticket, { httpOnly: true, sameSite: 'strict', secure: publicUrl(req).startsWith('https:'), maxAge: SESSION_SEC * 1000 })
}

export function podcastAppsRouter(services: V2Services): Router {
  const r = express.Router()
  const db = () => Podcast.sequelize as Sequelize
  const byPassword = outsideAuth({ api: 'podcasts', basic: true })

  const signedIn = [
    (req: Request, res: Response, next: NextFunction) => {
      void (async () => {
        const known = !req.headers.authorization && (await outsideSettings()).podcasts ? await fromCookie(req) : null
        if (!known) return byPassword(req, res, (err?: unknown) => (err ? next(err) : void startSession(req, res).then(() => next(), next)))
        if (known.readOnly && req.method !== 'GET') return void res.status(403).json({ error: 'This API key can only read' })
        req.user = known.user
        next()
      })().catch(next)
    },
    (req: Request, res: Response, next: NextFunction) => {
      // Podcasts carry no age ratings, so kids mode leaves them out here as everywhere.
      if (req.user!.get('kidsMode')) return void res.status(403).json({ error: 'Turn off kids mode first' })
      const named = req.params.user as string | undefined
      if (named !== undefined && named.toLowerCase() !== String(req.user!.get('username')).toLowerCase()) return void res.status(401).json({ error: 'Not your account' })
      next()
    }
  ]
  const json = express.json({ limit: '10mb', type: () => true })

  // What some apps ask first, to learn where everything is.
  r.get('/clientconfig.json', (req, res) => {
    const baseurl = `${publicUrl(req)}/`
    res.json({ mygpo: { baseurl }, 'mygpo-feedservice': { baseurl }, update_timeout: 604800 })
  })

  r.post('/api/2/auth/:user/login.json', ...signedIn, (_req, res) => void res.json({}))
  r.post('/api/2/auth/:user/logout.json', (_req, res) => void res.clearCookie(COOKIE).json({}))

  r.get(
    '/api/2/devices/:user.json',
    ...signedIn,
    wrap(async (req, res) => {
      const subscriptions = (await followedShows(uid(req))).length
      const apps = await PodcastApp.findAll({ where: { userId: uid(req) }, order: [['caption', 'ASC']] })
      res.json(apps.map((a) => ({ id: a.get('deviceId'), caption: a.get('caption'), type: a.get('type'), subscriptions })))
    })
  )

  /** Notes that an app was here, under the name it gives itself. */
  async function seen(req: Request, given: { caption?: unknown; type?: unknown } = {}) {
    const deviceId = String(req.params.device).slice(0, 100)
    const caption = typeof given.caption === 'string' && given.caption.trim() ? given.caption.trim().slice(0, 200) : undefined
    const type = DEVICE_TYPES.includes(given.type as string) ? (given.type as string) : undefined
    const where = { userId: uid(req), deviceId }
    const [row, created] = await PodcastApp.findOrCreate({ where, defaults: { ...where, caption: caption ?? deviceId, type: type ?? 'other', lastSeenAt: new Date() } })
    if (!created) await row.update({ ...(caption ? { caption } : {}), ...(type ? { type } : {}), lastSeenAt: new Date() })
  }

  r.post(
    '/api/2/devices/:user/:device.json',
    ...signedIn,
    json,
    wrap(async (req, res) => {
      await seen(req, (req.body ?? {}) as Record<string, unknown>)
      // Empty on purpose: apps take anything else for a failure.
      res.status(200).end()
    })
  )

  const sendFeeds = wrap(async (req, res) => {
    const shows = await followedShows(uid(req))
    const urls = shows.map((s) => s.get('feedUrl') as string)
    if (req.params.format === 'opml') return void res.type('text/x-opml; charset=utf-8').send(buildOpml(shows.map((s) => ({ title: s.get('title') as string, feedUrl: s.get('feedUrl') as string, siteUrl: s.get('siteUrl') as string | null }))))
    if (req.params.format === 'txt') return void res.type('text/plain; charset=utf-8').send(urls.join('\n'))
    res.json(urls)
  })
  const FORMAT = ':format'
  const formatOnly = (req: Request, res: Response, next: NextFunction) => (['json', 'txt', 'opml'].includes(String(req.params.format)) ? next() : void res.status(404).json({ error: 'Not found' }))
  r.get(`/subscriptions/:user.${FORMAT}`, formatOnly, ...signedIn, sendFeeds)
  r.get(`/subscriptions/:user/:device.${FORMAT}`, formatOnly, ...signedIn, sendFeeds)
  // An app's whole list. It only adds: an app that starts out empty must not unfollow everything.
  r.put(
    `/subscriptions/:user/:device.${FORMAT}`,
    formatOnly,
    ...signedIn,
    express.text({ limit: '10mb', type: () => true }),
    wrap(async (req, res) => {
      const text = typeof req.body === 'string' ? req.body : ''
      let add: unknown[]
      try {
        add = req.params.format === 'opml' ? parseOpml(text).map((f) => f.feedUrl) : req.params.format === 'txt' ? text.split(/\s+/) : (JSON.parse(text) as unknown[])
      } catch {
        return void res.status(400).json({ error: "Can't read that list" })
      }
      await seen(req)
      await applyFeedChanges(db(), req.user!, { add }, { queue: services.queue })
      res.status(200).end()
    })
  )

  const getFeeds = wrap(async (req, res) => {
    const timestamp = now()
    res.json({ ...(await feedChanges(uid(req), sinceOf(req))), timestamp })
  })
  const postFeeds = wrap(async (req, res) => {
    const body = (req.body ?? {}) as { add?: unknown; remove?: unknown }
    if (req.params.device) await seen(req)
    await applyFeedChanges(db(), req.user!, body, { queue: services.queue })
    res.json({ timestamp: now(), update_urls: [] })
  })
  r.get('/api/2/subscriptions/:user/:device.json', ...signedIn, getFeeds)
  r.post('/api/2/subscriptions/:user/:device.json', ...signedIn, json, postFeeds)

  const getEpisodes = wrap(async (req, res) => {
    const timestamp = now()
    let actions = await episodeActions(uid(req), sinceOf(req))
    if (typeof req.query.podcast === 'string') actions = actions.filter((a) => a.podcast === req.query.podcast)
    res.json({ actions, timestamp })
  })
  const postEpisodes = wrap(async (req, res) => {
    const list = Array.isArray(req.body) ? req.body : (req.body as { actions?: unknown } | null)?.actions
    if (!Array.isArray(list)) return void res.status(400).json({ error: 'Send a list of actions' })
    await applyEpisodeActions(uid(req), list)
    res.json({ timestamp: now(), update_urls: [] })
  })
  r.get('/api/2/episodes/:user.json', ...signedIn, getEpisodes)
  r.post('/api/2/episodes/:user.json', ...signedIn, json, postEpisodes)

  for (const prefix of ['/index.php/apps/gpoddersync', '/apps/gpoddersync']) {
    r.get(`${prefix}/subscriptions`, ...signedIn, getFeeds)
    r.post(`${prefix}/subscription_change/create`, ...signedIn, json, postFeeds)
    r.get(`${prefix}/episode_action`, ...signedIn, getEpisodes)
    r.post(`${prefix}/episode_action/create`, ...signedIn, json, postEpisodes)
  }
  return r
}
