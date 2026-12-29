import { randomBytes } from 'node:crypto'
import { PodcastSyncAccount, User, PODCAST_SYNC_KINDS, type PodcastSyncKind } from '../model/index.js'
import type { Sequelize } from 'sequelize'
import { decrypt, encrypt } from '../acquisition/secrets.js'
import type { JobQueue } from '../jobs/queue.js'
import { inTurn } from '../jobs/turns.js'
import { APP_NAME } from '../meta.js'
import { guardedFetch } from '../net/guard.js'
import { applyEpisodeActions, applyFeedChanges, episodeActions, feedChanges, type EpisodeAction } from './exchange.js'
import { feedKey } from './feed.js'

// Keeps someone's podcasts here in step with an account they have elsewhere: a gpodder.net style
// server, or the podcast sync app of their Nextcloud. Each sync first takes what changed there,
// then sends what changed here.

const bad = (message: string) => Object.assign(new Error(message), { name: 'BadInput' })
const TIMEOUT_MS = 30_000
const MAX_ANSWER = 30_000_000
const PER_POST = 200

/** How each kind of server spells the four things there are to ask. */
interface Wire {
  feeds: { get: string; post: string }
  episodes: { get: string; post: string }
}

function wireOf(kind: PodcastSyncKind, username: string, deviceId: string): Wire {
  if (kind === 'nextcloud') {
    const at = '/index.php/apps/gpoddersync'
    return { feeds: { get: `${at}/subscriptions`, post: `${at}/subscription_change/create` }, episodes: { get: `${at}/episode_action`, post: `${at}/episode_action/create` } }
  }
  const user = encodeURIComponent(username)
  const feeds = `/api/2/subscriptions/${user}/${encodeURIComponent(deviceId)}.json`
  const episodes = `/api/2/episodes/${user}.json`
  return { feeds: { get: feeds, post: feeds }, episodes: { get: episodes, post: episodes } }
}

interface Login {
  kind: PodcastSyncKind
  server: string
  username: string
  password: string
  deviceId: string
  allowPrivate: boolean
}

async function call(login: Login, path: string, body?: unknown, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const home = new URL(login.server).origin
  const authorization = `Basic ${Buffer.from(`${login.username}:${login.password}`).toString('base64')}`
  const timeout = AbortSignal.timeout(TIMEOUT_MS)
  let res: Response
  try {
    res = await guardedFetch(
      `${login.server}${path}`,
      { method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body), signal: signal ? AbortSignal.any([signal, timeout]) : timeout },
      {
        allowPrivate: login.allowPrivate,
        // The password goes to the server it was given for and nowhere else.
        headersFor: (url) => ({ 'User-Agent': APP_NAME, Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(new URL(url).origin === home ? { Authorization: authorization } : {}) })
      }
    )
  } catch (err) {
    if ((err as Error).name === 'BadInput') throw err
    throw bad(`Could not reach the podcast sync server: ${(err as Error).message}`)
  }
  if (res.status === 401 || res.status === 403) throw bad('The podcast sync server refused the name or password')
  if (res.status === 404) throw bad(login.kind === 'nextcloud' ? 'That Nextcloud has no podcast sync. Install the GPodder Sync app on it first.' : 'There is no podcast sync server at that address')
  if (!res.ok) throw bad(`The podcast sync server answered with an error (${res.status})`)
  if (Number(res.headers.get('content-length') ?? 0) > MAX_ANSWER) throw bad('The podcast sync server sent too much')
  const text = await res.text()
  if (!text.trim()) return {}
  try {
    const json = JSON.parse(text) as unknown
    return json && typeof json === 'object' ? (json as Record<string, unknown>) : {}
  } catch {
    throw bad('There is no podcast sync server at that address')
  }
}

const timeOf = (answer: Record<string, unknown>, fallback: number) => (Number.isInteger(answer.timestamp) && (answer.timestamp as number) > 0 ? (answer.timestamp as number) : fallback)

async function loginOf(account: PodcastSyncAccount, user: User): Promise<Login> {
  return {
    kind: account.get('kind') as PodcastSyncKind,
    server: account.get('server') as string,
    username: account.get('username') as string,
    password: await decrypt(account.get('password') as string),
    deviceId: account.get('deviceId') as string,
    // As for notifications: only an admin may point the server at the home network.
    allowPrivate: user.get('role') === 'admin'
  }
}

const sayHello = (login: Login) => (login.kind === 'gpodder' ? call(login, `/api/2/devices/${encodeURIComponent(login.username)}/${encodeURIComponent(login.deviceId)}.json`, { caption: APP_NAME, type: 'server' }) : call(login, `${wireOf(login.kind, login.username, login.deviceId).feeds.get}?since=${Math.floor(Date.now() / 1000)}`))

/** Checks the name and password with the other server, then keeps them. */
export async function addSyncAccount(user: User, input: Record<string, unknown>): Promise<PodcastSyncAccount> {
  const kind = input.kind as PodcastSyncKind
  if (!PODCAST_SYNC_KINDS.includes(kind)) throw bad('Choose what kind of podcast sync server it is')
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  const username = text(input.username)
  const password = typeof input.password === 'string' ? input.password : ''
  if (!username || !password || username.length > 200) throw bad('Give the name and password of your account there')
  let server = text(input.server) || (kind === 'gpodder' ? 'https://gpodder.net' : '')
  if (server && !/^https?:\/\//i.test(server)) server = `https://${server}`
  let url: URL
  try {
    url = new URL(server)
  } catch {
    throw bad('Give the address of the podcast sync server')
  }
  server = `${url.origin}${url.pathname.replace(/\/(index\.php\/?)?$/, '')}`
  if (server.length > 500) throw bad('Give the address of the podcast sync server')
  const userId = user.get('id') as string
  if ((await PodcastSyncAccount.count({ where: { userId } })) >= 5) throw bad('That is as many podcast sync accounts as one person can have')
  const login: Login = { kind, server, username, password, deviceId: `biblionox-${randomBytes(4).toString('hex')}`, allowPrivate: user.get('role') === 'admin' }
  await sayHello(login)
  return PodcastSyncAccount.create({ userId, kind, server, username, password: await encrypt(password), deviceId: login.deviceId, createdAt: new Date() })
}

export interface SyncReport {
  followed: number
  unfollowed: number
  placesIn: number
  placesOut: number
}

/** One round with one account. Errors are kept on the account and thrown. */
export function syncAccount(sequelize: Sequelize, id: string, options: { queue?: JobQueue; signal?: AbortSignal } = {}): Promise<SyncReport> {
  return inTurn(`podcast-sync:${id}`, async () => {
    const account = await PodcastSyncAccount.findByPk(id)
    const user = account && (await User.findByPk(account.get('userId') as string))
    if (!account || !user) throw bad('That account was removed')
    try {
      const report = await round(sequelize, account, user, options)
      await account.update({ lastSyncedAt: new Date(), lastError: null })
      return report
    } catch (err) {
      await account.update({ lastError: (err as Error).message.slice(0, 1000) })
      throw err
    }
  })
}

async function round(sequelize: Sequelize, account: PodcastSyncAccount, user: User, options: { queue?: JobQueue; signal?: AbortSignal }): Promise<SyncReport> {
  const userId = user.get('id') as string
  const login = await loginOf(account, user)
  const wire = wireOf(login.kind, login.username, login.deviceId)
  const sentAt = account.get('sentAt') as Date | null
  const clock = Math.floor(Date.now() / 1000)

  const theirs = await call(login, `${wire.feeds.get}?since=${account.get('subscriptionsSince')}`, undefined, options.signal)
  const places = await call(login, `${wire.episodes.get}?since=${account.get('episodesSince')}`, undefined, options.signal)
  const taken = await applyFeedChanges(sequelize, user, theirs, { queue: options.queue, heldSince: sentAt })
  const applied = await applyEpisodeActions(userId, places.actions)
  // From here on, what changes is somebody's own doing. The pause keeps what was just taken over
  // on the earlier side of the line.
  await new Promise((done) => setTimeout(done, 5))
  const line = new Date()

  const key = (u: string) => {
    try {
      return feedKey(u)
    } catch {
      return u
    }
  }
  const told = (v: unknown) => new Set((Array.isArray(v) ? v : []).map((u) => key(String(u))))
  const [knownAdds, knownRemoves] = [told(theirs.add), told(theirs.remove)]
  const ours = await feedChanges(userId, sentAt)
  const add = ours.add.filter((u) => !knownAdds.has(key(u)))
  const remove = ours.remove.filter((u) => !knownRemoves.has(key(u)))
  if (add.length || remove.length) await call(login, wire.feeds.post, { add, remove }, options.signal)

  const back = new Set(applied)
  const send = (await episodeActions(userId, sentAt)).filter((a) => !back.has(a.episode))
  for (let i = 0; i < send.length; i += PER_POST) {
    const some: EpisodeAction[] = send.slice(i, i + PER_POST)
    await call(login, wire.episodes.post, login.kind === 'gpodder' ? some.map((a) => ({ ...a, device: login.deviceId })) : some, options.signal)
  }
  // Their clock as it stood when they answered, not after our changes went in: another app may
  // have changed something in between.
  await account.update({ sentAt: line, subscriptionsSince: timeOf(theirs, clock), episodesSince: timeOf(places, clock) })
  return { followed: taken.add.length, unfollowed: taken.remove.length, placesIn: applied.length, placesOut: send.length }
}

export const PODCAST_SYNC_JOB = 'podcasts.sync'
export const PODCAST_SYNC_EVERY = 30 * 60_000

export function definePodcastSyncJob(queue: JobQueue, sequelize: Sequelize, options: { reschedule?: boolean } = {}) {
  if (options.reschedule !== false) queue.every(PODCAST_SYNC_JOB, PODCAST_SYNC_EVERY)
  queue.define<Record<string, unknown>, { accounts?: number; errors?: number }>(PODCAST_SYNC_JOB, {
    maxAttempts: 1,
    stages: [
      {
        name: 'sync',
        async run(ctx) {
          const accounts = await PodcastSyncAccount.findAll({ attributes: ['id'], order: [['lastSyncedAt', 'ASC']] })
          let errors = 0
          for (const a of accounts) {
            if (ctx.signal.aborted) break
            // What went wrong is kept on the account, where its owner sees it.
            await syncAccount(sequelize, a.get('id') as string, { queue, signal: ctx.signal }).catch(() => errors++)
          }
          Object.assign(ctx.state, { accounts: accounts.length, errors })
        }
      }
    ]
  })
}
