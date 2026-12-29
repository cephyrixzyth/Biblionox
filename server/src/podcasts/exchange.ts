import { Op, type Sequelize } from 'sequelize'
import type { JobQueue } from '../jobs/queue.js'
import { Podcast, PodcastEpisode, PodcastProgress, PodcastSubscription, PodcastUnfollow, PodcastWaitingPlace, type User } from '../model/index.js'
import { cleanFeedUrl, feedKey, sha256 } from './feed.js'
import { applyRetention, follow, subscribe, unfollow } from './shows.js'

// What podcast apps tell each other: which feeds someone follows, and how far they are in which
// episode, each with a time. The server speaks it both ways: to apps that sync with it, and as
// an app itself to an account someone has elsewhere. Episodes are known by their feed and file
// address (or the id the feed gives them), since every app has its own ids.
//
// Private shows stay out of all of it: their address often is the key to them.

const REFRESH_JOB = 'podcasts.refresh'
/** This close to the end counts as played: credits, and apps that stop a little early. */
const NEARLY_DONE_SEC = 20
/** Places in episodes the feed never lists are kept this long. */
const WAIT_DAYS = 30
const MAX_WAITING = 5000

export interface FeedChanges {
  add: string[]
  remove: string[]
}

export interface EpisodeAction {
  podcast: string
  episode: string
  guid?: string
  action: string
  timestamp: string
  started?: number
  position?: number
  total?: number
}

const chunks = <T>(list: T[], size: number) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size))

/** An address as apps send it, made comparable. Null for anything that isn't one. */
function keyOf(url: unknown): string | null {
  try {
    return feedKey(cleanFeedUrl(url))
  } catch {
    return null
  }
}

/** The shows someone follows that other apps may hear about. */
async function followed(userId: string) {
  const subs = new Map((await PodcastSubscription.findAll({ where: { userId } })).map((s) => [s.get('podcastId') as string, s.get('createdAt') as Date]))
  const shows: Podcast[] = []
  for (const ids of chunks([...subs.keys()], 500)) shows.push(...(await Podcast.findAll({ attributes: ['id', 'feedUrl', 'feedHash', 'title', 'siteUrl'], where: { id: { [Op.in]: ids }, ownerId: null, feedUrl: { [Op.like]: 'http%' } } })))
  return shows.map((show) => ({ show, since: subs.get(show.get('id') as string)! }))
}

export const followedShows = async (userId: string) => (await followed(userId)).map((f) => f.show)

/** Feeds followed and unfollowed since a moment; with none, everything followed now. */
export async function feedChanges(userId: string, since: Date | null): Promise<FeedChanges> {
  const add = (await followed(userId)).filter((f) => !since || f.since >= since).map((f) => f.show.get('feedUrl') as string)
  const gone = since ? await PodcastUnfollow.findAll({ where: { userId, at: { [Op.gte]: since } } }) : []
  return { add, remove: gone.map((g) => g.get('feedUrl') as string) }
}

/**
 * Follows and unfollows what another app says. `heldSince` is when the two sides last agreed:
 * what the person did here after that wins over what the other side says. Feeds new to the server
 * are added for members and read by the check job; others can only follow shows already here.
 */
export async function applyFeedChanges(sequelize: Sequelize, user: User, changes: { add?: unknown; remove?: unknown }, options: { queue?: JobQueue; heldSince?: Date | null } = {}): Promise<FeedChanges> {
  const userId = user.get('id') as string
  const member = ['admin', 'user'].includes(user.get('role') as string)
  const list = (v: unknown) => new Map((Array.isArray(v) ? v.slice(0, 2000) : []).flatMap((u): [string, string][] => ((k) => (k ? [[k, String(u)]] : []))(keyOf(u))))
  const [add, remove] = [list(changes.add), list(changes.remove)]
  const held = options.heldSince ?? null
  const done: FeedChanges = { add: [], remove: [] }
  let fresh = false
  for (const [key, url] of add) {
    const known = await Podcast.findOne({ where: { feedHash: key } })
    if (held && (await PodcastUnfollow.findOne({ where: { userId, feedHash: key, at: { [Op.gte]: held } } }))) continue
    if (known) {
      if (await follow(userId, known)) done.add.push(url)
    } else if (member) {
      try {
        await subscribe(sequelize, userId, { feedUrl: url, check: false })
        fresh = true
        done.add.push(url)
      } catch {
        // One bad address must not keep the rest from being followed.
      }
    }
  }
  for (const [key, url] of remove) {
    if (add.has(key)) continue
    const known = await Podcast.findOne({ where: { feedHash: key } })
    const sub = known && (await PodcastSubscription.findOne({ where: { userId, podcastId: known.get('id') } }))
    if (!sub || (held && (sub.get('createdAt') as Date) >= held)) continue
    await unfollow(userId, known)
    done.remove.push(url)
  }
  if (fresh) await options.queue?.enqueue(REFRESH_JOB, {})
  return done
}

/** Times come without a zone and mean UTC; some apps send seconds. */
export function actionTime(value: unknown, now = Date.now()): Date | null {
  const t = typeof value === 'number' ? value * 1000 : typeof value === 'string' && value ? Date.parse(/(Z|[+-]\d\d:?\d\d)$/i.test(value) ? value : `${value.replace(' ', 'T')}Z`) : NaN
  // A clock that runs ahead would otherwise win over everything that comes after.
  return Number.isFinite(t) ? new Date(Math.min(t, now)) : null
}
const stamp = (d: Date) => d.toISOString().slice(0, 19)

/** How far someone is in each episode that changed since a moment. */
export async function episodeActions(userId: string, since: Date | null, limit = 20_000): Promise<EpisodeAction[]> {
  const rows = await PodcastProgress.findAll({ where: { userId, ...(since ? { storedAt: { [Op.gte]: since } } : {}) }, order: [['storedAt', 'ASC'], ['id', 'ASC']], limit })
  const out: EpisodeAction[] = []
  const feeds = new Map<string, string | null>()
  for (const some of chunks(rows, 500)) {
    const episodes = new Map((await PodcastEpisode.findAll({ attributes: ['id', 'podcastId', 'guid', 'enclosureUrl', 'durationSec'], where: { id: { [Op.in]: some.map((r) => r.get('episodeId') as string) } } })).map((e) => [e.get('id') as string, e]))
    const missing = [...new Set([...episodes.values()].map((e) => e.get('podcastId') as string))].filter((id) => !feeds.has(id))
    if (missing.length) for (const p of await Podcast.findAll({ attributes: ['id', 'feedUrl', 'ownerId'], where: { id: { [Op.in]: missing } } })) feeds.set(p.get('id') as string, p.get('ownerId') || !/^http/i.test(p.get('feedUrl') as string) ? null : (p.get('feedUrl') as string))
    for (const r of some) {
      const e = episodes.get(r.get('episodeId') as string)
      const podcast = e && feeds.get(e.get('podcastId') as string)
      if (!e?.get('enclosureUrl') || !podcast) continue
      const total = Math.round(Number(r.get('durationSec') ?? e.get('durationSec') ?? 0)) || Math.max(1, Math.round(Number(r.get('positionSec'))))
      out.push({
        podcast,
        episode: e.get('enclosureUrl') as string,
        guid: e.get('guid') as string,
        action: 'play',
        timestamp: stamp(r.get('updatedAt') as Date),
        started: 0,
        position: r.get('finished') ? total : Math.min(total, Math.round(Number(r.get('positionSec')))),
        total
      })
    }
  }
  return out
}

/** Saves one place someone reached elsewhere, unless what is here is newer. */
async function applyOne(userId: string, episode: PodcastEpisode, a: EpisodeAction, at: Date): Promise<boolean> {
  const episodeId = episode.get('id') as string
  const row = await PodcastProgress.findOne({ where: { userId, episodeId } })
  // Times travel in whole seconds; within one, the place further on counts.
  const second = (d: Date) => Math.floor(d.getTime() / 1000)
  const ahead = row ? second(at) - second(row.get('updatedAt') as Date) : 1
  if (ahead < 0 || (ahead === 0 && (a.action === 'new' || row!.get('finished') || Number(a.position) <= Number(row!.get('positionSec'))))) return false
  if (a.action === 'new') {
    await row?.destroy()
    return !!row
  }
  const position = Number(a.position)
  if (!Number.isFinite(position) || position < 0) return false
  const total = Number(a.total) > 0 ? Number(a.total) : ((row?.get('durationSec') ?? episode.get('durationSec')) as number | null)
  const finished = !!row?.get('finished') || (!!total && position >= total - Math.min(NEARLY_DONE_SEC, total / 10))
  const values = { positionSec: finished ? 0 : position, durationSec: total ?? null, finished, device: null, updatedAt: at }
  // Silent, or the time it is saved would take the place of the time it was reached.
  if (row) await row.update(values, { silent: true })
  else await PodcastProgress.findOrCreate({ where: { userId, episodeId }, defaults: { userId, episodeId, ...values }, silent: true } as never)
  if (finished) await applyRetention(episode.get('podcastId') as string)
  return true
}

/** The episodes of a show that some actions are about, by the id the feed gives or the file's address. */
async function episodesFor(podcastId: string, actions: EpisodeAction[]) {
  const byGuid = new Map<string, PodcastEpisode>()
  const byFile = new Map<string, PodcastEpisode>()
  const attributes = ['id', 'podcastId', 'guidHash', 'enclosureUrl', 'durationSec']
  const guids = [...new Set(actions.filter((a) => a.guid).map((a) => sha256(a.guid!)))]
  for (const some of chunks(guids, 300)) for (const e of await PodcastEpisode.findAll({ attributes, where: { podcastId, guidHash: { [Op.in]: some } } })) byGuid.set(e.get('guidHash') as string, e)
  const rest = actions.filter((a) => !a.guid || !byGuid.has(sha256(a.guid)))
  // File addresses are long text without an index, so they are matched here, one show at a time.
  if (rest.length) for (const e of await PodcastEpisode.findAll({ attributes, where: { podcastId } })) if (e.get('enclosureUrl')) byFile.set(e.get('enclosureUrl') as string, e)
  return (a: EpisodeAction) => (a.guid ? byGuid.get(sha256(a.guid)) : undefined) ?? byFile.get(a.episode)
}

/** Reads what an app sent, leaving out what isn't about listening. */
function readable(input: unknown): { a: EpisodeAction; at: Date; key: string }[] {
  const newest = new Map<string, { a: EpisodeAction; at: Date; key: string }>()
  for (const raw of Array.isArray(input) ? input.slice(0, 20_000) : []) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as Record<string, unknown>
    const action = String(r.action ?? '').toLowerCase()
    const key = keyOf(r.podcast)
    const at = actionTime(r.timestamp) ?? new Date()
    if (!key || (action !== 'play' && action !== 'new') || typeof r.episode !== 'string' || !r.episode || r.episode.length > 4000) continue
    const guid = typeof r.guid === 'string' && r.guid ? r.guid.slice(0, 4000) : undefined
    const a: EpisodeAction = { podcast: String(r.podcast), episode: r.episode, guid, action, timestamp: stamp(at), position: Number(r.position ?? -1), total: Number(r.total ?? -1) }
    // Only the last word on each episode matters.
    const id = `${key} ${guid ?? r.episode}`
    const had = newest.get(id)
    if (!had || had.at <= at) newest.set(id, { a, at, key })
  }
  return [...newest.values()]
}

/**
 * Saves how far someone got in other apps. Places in episodes the server hasn't read about yet
 * (the feed was only just added) wait for the feed. Returns the files of the episodes that changed.
 */
export async function applyEpisodeActions(userId: string, input: unknown): Promise<string[]> {
  const byShow = new Map<string, { a: EpisodeAction; at: Date }[]>()
  for (const { key, ...rest } of readable(input)) byShow.set(key, [...(byShow.get(key) ?? []), rest])
  const changed: string[] = []
  for (const [key, actions] of byShow) {
    const show = await Podcast.findOne({ attributes: ['id'], where: { feedHash: key } })
    // Nobody here follows it, so there is nothing to keep a place in.
    if (!show) continue
    const podcastId = show.get('id') as string
    const find = await episodesFor(podcastId, actions.map((x) => x.a))
    for (const { a, at } of actions) {
      const episode = find(a)
      if (episode) {
        if (await applyOne(userId, episode, a, at)) changed.push(a.episode)
      } else if (a.action === 'play' && (await PodcastWaitingPlace.count({ where: { userId } })) < MAX_WAITING) {
        const where = { userId, podcastId, episodeHash: sha256(a.guid ?? a.episode) }
        const [row, created] = await PodcastWaitingPlace.findOrCreate({ where, defaults: { ...where, action: a, at, createdAt: new Date() } })
        if (!created && (row.get('at') as Date) < at) await row.update({ action: a, at })
      }
    }
  }
  return changed
}

/** After a feed was read: gives the places that waited for its episodes, and lets go of old ones. */
export async function applyWaiting(podcastId: string): Promise<number> {
  await PodcastWaitingPlace.destroy({ where: { createdAt: { [Op.lt]: new Date(Date.now() - WAIT_DAYS * 86_400_000) } } })
  const rows = await PodcastWaitingPlace.findAll({ where: { podcastId } })
  if (!rows.length) return 0
  const find = await episodesFor(podcastId, rows.map((r) => r.get('action') as EpisodeAction))
  let n = 0
  for (const r of rows) {
    const a = r.get('action') as EpisodeAction
    const episode = find(a)
    if (!episode) continue
    if (await applyOne(r.get('userId') as string, episode, a, r.get('at') as Date)) n++
    await r.destroy()
  }
  return n
}
