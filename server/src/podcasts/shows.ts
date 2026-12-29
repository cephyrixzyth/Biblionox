import { existsSync, rmSync } from 'node:fs'
import { Op, type Sequelize } from 'sequelize'
import { Library, LIBRARY_FORMATS, Podcast, PodcastEpisode, PodcastProgress, PodcastSubscription, PodcastUnfollow, PodcastWaitingPlace, type LibraryType } from '../model/index.js'
import { applyWaiting } from './exchange.js'
import { sealLogin, signFor, signOf, splitLogin } from './login.js'
import { matchesRules, type EpisodeRules } from './rules.js'
import { cleanFeedUrl, feedKey, fetchFeed, parseFeed, sha256, type FeedEpisode, type ParsedFeed } from './feed.js'

/** Most new episodes queued by one check, so a feed that resets its ids can't flood the downloads. */
export const AUTO_DOWNLOAD_CAP = 5
/** Checks wait longer after each failure, up to a day. */
const MAX_BACKOFF_MINUTES = 24 * 60

const bad = (message: string) => Object.assign(new Error(message), { name: 'BadInput' })

export interface RefreshResult {
  /** Episodes seen for the first time. */
  found: number
  /** Ids of episodes that should now be downloaded. */
  toDownload: string[]
  changed: boolean
}

// Feed checks write in one transaction each, one at a time: SQLite allows one writer, and two checks
// of one show would race to add the same episodes.
let writing: Promise<unknown> = Promise.resolve()
function oneAtATime<T>(fn: () => Promise<T>): Promise<T> {
  const run = writing.then(fn)
  writing = run.catch(() => undefined)
  return run
}

function showFields(feed: ParsedFeed) {
  const s = feed.show
  return {
    title: s.title,
    author: s.author ?? null,
    description: s.description ?? null,
    imageUrl: s.imageUrl ?? null,
    siteUrl: s.siteUrl ?? null,
    language: s.language ?? null,
    explicit: s.explicit,
    categories: s.categories,
    people: s.people,
    funding: s.funding
  }
}

function episodeFields(e: FeedEpisode) {
  return {
    title: e.title,
    description: e.description ?? null,
    publishedAt: e.publishedAt ?? null,
    durationSec: e.durationSec ?? null,
    season: e.season ?? null,
    episode: e.episode ?? null,
    episodeType: e.episodeType ?? null,
    enclosureUrl: e.enclosureUrl ?? null,
    enclosureType: e.enclosureType ?? null,
    enclosureSize: e.enclosureSize ?? null,
    imageUrl: e.imageUrl ?? null,
    link: e.link ?? null,
    chaptersUrl: e.chaptersUrl ?? null,
    transcriptUrl: e.transcriptUrl ?? null,
    explicit: e.explicit,
    people: e.people
  }
}

/** The library a show's downloads go into: its own, else the first podcasts library with a folder. */
export async function podcastLibrary(libraryId: string | null) {
  const usable = (l: Library | null) => !!l && LIBRARY_FORMATS[l.get('type') as LibraryType].includes('audiobook') && ((l.get('folders') as string[]) ?? []).length > 0
  if (libraryId) {
    const lib = await Library.findByPk(libraryId)
    if (usable(lib)) return lib
  }
  const all = await Library.findAll({ where: { type: 'podcasts' }, order: [['createdAt', 'ASC']] })
  return all.find(usable) ?? null
}

/** Follows a show for someone. False when they already did. */
export async function follow(userId: string, podcast: Podcast): Promise<boolean> {
  const [, created] = await PodcastSubscription.findOrCreate({ where: { userId, podcastId: podcast.get('id') }, defaults: { userId, podcastId: podcast.get('id') } })
  await PodcastUnfollow.destroy({ where: { userId, feedHash: podcast.get('feedHash') } })
  return created
}

/** Unfollows a show, and remembers when, so podcast apps kept in step drop it too. */
export async function unfollow(userId: string, podcast: Podcast): Promise<boolean> {
  const gone = await PodcastSubscription.destroy({ where: { userId, podcastId: podcast.get('id') } })
  // A private show's address may be a secret, and is never handed to other apps.
  if (!gone || podcast.get('ownerId')) return !!gone
  const feedHash = podcast.get('feedHash') as string
  const at = new Date()
  const [row, created] = await PodcastUnfollow.findOrCreate({ where: { userId, feedHash }, defaults: { userId, feedHash, feedUrl: podcast.get('feedUrl'), at } })
  if (!created) await row.update({ at })
  return true
}

/** Saves what a feed says. New episodes are added; known ones are updated in place. */
async function store(sequelize: Sequelize, podcast: Podcast, feed: ParsedFeed, firstCheck: boolean): Promise<RefreshResult> {
  return oneAtATime(() =>
    sequelize.transaction(async (transaction) => {
      const podcastId = podcast.get('id') as string
      const known = new Map(
        (await PodcastEpisode.findAll({ attributes: ['id', 'guidHash', 'status'], where: { podcastId }, transaction })).map((e) => [e.get('guidHash') as string, e])
      )
      const added: { id: string; publishedAt?: Date }[] = []
      const lastEpisodeAt = podcast.get('lastEpisodeAt') as Date | null
      const rules = podcast.get('rules') as EpisodeRules | null
      for (const e of feed.episodes) {
        const hash = sha256(e.guid)
        const row = known.get(hash)
        if (row) {
          // Feeds fix typos and move files to new hosts; keep up, but leave the status alone.
          await PodcastEpisode.update(episodeFields(e), { where: { id: row.get('id') }, transaction })
          continue
        }
        const wanted = matchesRules(e, rules)
        const created = await PodcastEpisode.create({ podcastId, guid: e.guid, guidHash: hash, ...episodeFields(e), status: wanted ? 'new' : 'ignored' }, { transaction })
        known.set(hash, created)
        if (wanted) added.push({ id: created.get('id') as string, publishedAt: e.publishedAt })
      }
      const newest = feed.episodes.find((e) => e.publishedAt)?.publishedAt ?? null
      podcast.set({ ...showFields(feed), lastEpisodeAt: newest ?? lastEpisodeAt })
      await podcast.save({ transaction })

      let toDownload: string[] = []
      if (podcast.get('autoDownload')) {
        if (firstCheck) {
          // A new subscription downloads the latest episode, not the whole back catalogue.
          const latest = feed.episodes[0]
          const row = latest ? known.get(sha256(latest.guid)) : undefined
          if (row) toDownload = [row.get('id') as string]
        } else {
          // Episodes the feed adds from now on. Old episodes that only now appear (a feed that
          // grew its history, say) are left for the person to pick.
          toDownload = added
            .filter((a) => !lastEpisodeAt || !a.publishedAt || a.publishedAt.getTime() >= lastEpisodeAt.getTime() - 24 * 3600_000)
            .slice(0, AUTO_DOWNLOAD_CAP)
            .map((a) => a.id)
        }
      }
      return { found: firstCheck ? 0 : added.length, toDownload, changed: true }
    })
  )
}

/** Fetches a show's feed and saves what's new. Errors are recorded on the show and thrown. */
export async function refreshPodcast(sequelize: Sequelize, podcastId: string, options: { force?: boolean; signal?: AbortSignal } = {}): Promise<RefreshResult> {
  const podcast = await Podcast.findByPk(podcastId)
  if (!podcast) throw new Error('The show was removed')
  const firstCheck = !podcast.get('lastCheckedAt')
  const every = podcast.get('checkEveryMinutes') as number
  // A show brought over without a feed (episodes uploaded by hand) has nothing to check.
  if (!/^https?:\/\//i.test(podcast.get('feedUrl') as string)) {
    podcast.set({ nextCheckAt: new Date(Date.now() + 365 * 24 * 3600_000) })
    await podcast.save()
    return { found: 0, toDownload: [], changed: false }
  }
  try {
    const cache = options.force || firstCheck ? {} : { etag: podcast.get('etag') as string | null, lastModified: podcast.get('lastModified') as string | null }
    const fetched = await fetchFeed(podcast.get('feedUrl') as string, cache, options.signal, await signOf(podcast))
    let result: RefreshResult = { found: 0, toDownload: [], changed: false }
    let feedUrl = fetched.movedPermanently ? fetched.url : (podcast.get('feedUrl') as string)
    if (fetched.xml !== null) {
      const feed = parseFeed(fetched.xml, fetched.url)
      if (feed.show.newFeedUrl && feed.show.newFeedUrl !== feedUrl) feedUrl = feed.show.newFeedUrl
      result = await store(sequelize, podcast, feed, firstCheck)
      await applyWaiting(podcastId)
    }
    await movedTo(podcast, feedUrl)
    podcast.set({
      etag: fetched.xml !== null ? (fetched.etag ?? null) : podcast.get('etag'),
      lastModified: fetched.xml !== null ? (fetched.lastModified ?? null) : podcast.get('lastModified'),
      lastCheckedAt: new Date(),
      nextCheckAt: new Date(Date.now() + every * 60_000),
      lastError: null,
      failures: 0
    })
    await podcast.save()
    return result
  } catch (err) {
    const failures = (podcast.get('failures') as number) + 1
    podcast.set({
      lastError: (err as Error).message.slice(0, 2000),
      failures,
      lastCheckedAt: new Date(),
      nextCheckAt: new Date(Date.now() + Math.min(MAX_BACKOFF_MINUTES, every * 2 ** Math.min(failures, 6)) * 60_000)
    })
    await podcast.save()
    throw err
  }
}

/** Follows a show to its new feed address, unless another show already has that address. */
async function movedTo(podcast: Podcast, url: string) {
  if (url === podcast.get('feedUrl')) return
  const hash = feedKey(url, podcast.get('ownerId') as string | null)
  if (await Podcast.findOne({ attributes: ['id'], where: { feedHash: hash, id: { [Op.ne]: podcast.get('id') } } })) return
  podcast.set({ feedUrl: url, feedHash: hash })
}

/**
 * Subscribes someone to a feed. A feed already on the server is shared; a new one is added and
 * checked at once (unless `check` is false), so a wrong address fails here rather than later.
 */
export async function subscribe(
  sequelize: Sequelize,
  userId: string,
  input: { feedUrl: unknown; libraryId?: string | null; autoDownload?: boolean; check?: boolean; login?: unknown; private?: boolean }
): Promise<{ podcast: Podcast; created: boolean; result: RefreshResult | null }> {
  const { url: feedUrl, login } = splitLogin(cleanFeedUrl(input.feedUrl), input.login)
  // What a sign-in opens is for the person who has it, not for everyone on the server.
  const ownerId = login || input.private ? userId : null
  const mine = { ownerId, login: login && (await sealLogin(login, feedUrl)) }
  const hash = feedKey(feedUrl, ownerId)
  let podcast = await Podcast.findOne({ where: { feedHash: hash } })
  let created = false
  let result: RefreshResult | null = null
  if (!podcast) {
    if (input.check !== false) {
      // Read the feed before adding anything, so a page that isn't a feed is refused cleanly.
      let feed: ParsedFeed
      let url = feedUrl
      try {
        const fetched = await fetchFeed(feedUrl, {}, undefined, login ? signFor(login, feedUrl) : undefined)
        feed = parseFeed(fetched.xml ?? '', fetched.url)
        if (fetched.movedPermanently) url = fetched.url
      } catch (err) {
        throw bad((err as Error).message)
      }
      const existing = url !== feedUrl ? await Podcast.findOne({ where: { feedHash: feedKey(url, ownerId) } }) : null
      if (existing) podcast = existing
      else {
        podcast = await Podcast.create({ feedUrl: url, feedHash: feedKey(url, ownerId), ...mine, title: feed.show.title, libraryId: input.libraryId ?? null, autoDownload: !!input.autoDownload })
        created = true
        result = await refreshPodcast(sequelize, podcast.get('id') as string)
        await podcast.reload()
      }
    } else {
      podcast = await Podcast.create({ feedUrl, feedHash: hash, ...mine, title: new URL(feedUrl).hostname, libraryId: input.libraryId ?? null, autoDownload: !!input.autoDownload, nextCheckAt: new Date() })
      created = true
    }
  }
  // A new password for a feed already here.
  if (!created && mine.login) await podcast.update({ login: mine.login, nextCheckAt: new Date() })
  await follow(userId, podcast)
  return { podcast, created, result }
}

/** Removes a downloaded episode's file. The episode stays listed and can be played from the feed. */
export async function removeDownload(episode: PodcastEpisode, status: 'removed' | 'new' = 'removed') {
  const file = episode.get('filePath') as string | null
  if (file && existsSync(file)) rmSync(file, { force: true })
  episode.set({ status, filePath: null, fileSize: null, downloadedAt: null })
  await episode.save()
}

/**
 * Applies a show's keep rules to its downloads: at most `keepEpisodes` of them, none published
 * more than `keepDays` ago, and with `removePlayed` none that every subscriber has finished.
 * Returns how many downloads were removed.
 */
export async function applyRetention(podcastId: string, now = new Date()): Promise<number> {
  const podcast = await Podcast.findByPk(podcastId)
  if (!podcast) return 0
  const keep = podcast.get('keepEpisodes') as number
  const days = podcast.get('keepDays') as number
  const removePlayed = podcast.get('removePlayed') as boolean
  if (!keep && !days && !removePlayed) return 0
  const downloaded = await PodcastEpisode.findAll({
    where: { podcastId, status: 'downloaded' },
    order: [
      ['publishedAt', 'DESC'],
      ['createdAt', 'DESC']
    ]
  })
  const doomed = new Set<PodcastEpisode>()
  if (keep > 0) for (const e of downloaded.slice(keep)) doomed.add(e)
  if (days > 0) {
    const cutoff = now.getTime() - days * 24 * 3600_000
    for (const e of downloaded) {
      const at = (e.get('publishedAt') as Date | null) ?? (e.get('downloadedAt') as Date | null)
      if (at && at.getTime() < cutoff) doomed.add(e)
    }
  }
  if (removePlayed && downloaded.length) {
    const subscribers = (await PodcastSubscription.findAll({ attributes: ['userId'], where: { podcastId } })).map((s) => s.get('userId') as string)
    if (subscribers.length) {
      const finished = await PodcastProgress.findAll({
        attributes: ['episodeId', 'userId'],
        where: { episodeId: { [Op.in]: downloaded.map((e) => e.get('id') as string) }, userId: { [Op.in]: subscribers }, finished: true }
      })
      const count = new Map<string, number>()
      for (const f of finished) count.set(f.get('episodeId') as string, (count.get(f.get('episodeId') as string) ?? 0) + 1)
      for (const e of downloaded) if ((count.get(e.get('id') as string) ?? 0) >= subscribers.length) doomed.add(e)
    }
  }
  for (const e of doomed) await removeDownload(e)
  return doomed.size
}

/** Removes a show, its episodes and everyone's place in them; with `files`, its downloads too. */
export async function deletePodcast(podcastId: string, options: { files?: boolean } = {}) {
  const podcast = await Podcast.findByPk(podcastId)
  if (!podcast) return false
  if (options.files) {
    for (const e of await PodcastEpisode.findAll({ where: { podcastId, filePath: { [Op.ne]: null } } })) {
      const file = e.get('filePath') as string
      if (existsSync(file)) rmSync(file, { force: true })
    }
  }
  const episodeIds = (await PodcastEpisode.findAll({ attributes: ['id'], where: { podcastId } })).map((e) => e.get('id') as string)
  for (let i = 0; i < episodeIds.length; i += 500) await PodcastProgress.destroy({ where: { episodeId: { [Op.in]: episodeIds.slice(i, i + 500) } } })
  await PodcastEpisode.destroy({ where: { podcastId } })
  await PodcastWaitingPlace.destroy({ where: { podcastId } })
  for (const s of await PodcastSubscription.findAll({ where: { podcastId } })) await unfollow(s.get('userId') as string, podcast)
  await podcast.destroy()
  return true
}
