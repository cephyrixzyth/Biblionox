import { existsSync } from 'node:fs'
import express, { type Request, type Router } from 'express'
import { Op, type Sequelize } from 'sequelize'
import { requireUser } from '../auth/index.js'
import type { JobQueue } from '../jobs/queue.js'
import { Library, Podcast, PodcastEpisode, PodcastPreference, PodcastProgress, PodcastSubscription, PodcastSyncAccount } from '../model/index.js'
import { addSyncAccount, syncAccount } from '../podcasts/accounts.js'
import { episodeMime } from '../podcasts/download.js'
import { episodeChapters, episodeTranscript } from '../podcasts/extras.js'
import { cleanFeedUrl, feedKey } from '../podcasts/feed.js'
import { relayAudio } from '../podcasts/relay.js'
import { cleanRules } from '../podcasts/rules.js'
import { splitLogin } from '../podcasts/login.js'
import { PODCAST_REFRESH_JOB, queueEpisodes } from '../podcasts/jobs.js'
import { buildOpml, parseOpml } from '../podcasts/opml.js'
import { directorySettings, saveDirectorySettings, searchPodcasts } from '../podcasts/search.js'
import { applyRetention, deletePodcast, follow, refreshPodcast, removeDownload, subscribe, unfollow } from '../podcasts/shows.js'
import { wrap } from './util.js'
import { UUID } from '../ids.js'



const bad = (message: string) => Object.assign(new Error(message), { name: 'BadInput' })
const forbidden = (message: string) => Object.assign(new Error(message), { name: 'Forbidden' })

const role = (req: Request) => req.user!.get('role') as string
const userId = (req: Request) => req.user!.get('id') as string
/** Members add feeds, download and change show settings; requesters and guests listen. */
const isMember = (req: Request) => ['admin', 'user'].includes(role(req))
function needMember(req: Request) {
  if (!isMember(req)) throw forbidden('Not allowed for this account')
}

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : d ? new Date(d as string).toISOString() : null)

const showJson = (p: Podcast, extra: Record<string, unknown> = {}) => ({
  id: p.get('id'),
  title: p.get('title'),
  author: p.get('author'),
  description: p.get('description'),
  imageUrl: p.get('imageUrl'),
  siteUrl: p.get('siteUrl'),
  feedUrl: p.get('feedUrl'),
  language: p.get('language'),
  explicit: p.get('explicit'),
  categories: p.get('categories') ?? [],
  people: p.get('people'),
  funding: p.get('funding'),
  libraryId: p.get('libraryId'),
  autoDownload: p.get('autoDownload'),
  keepEpisodes: p.get('keepEpisodes'),
  keepDays: p.get('keepDays'),
  removePlayed: p.get('removePlayed'),
  checkEveryMinutes: p.get('checkEveryMinutes'),
  rules: p.get('rules') ?? {},
  private: !!p.get('ownerId'),
  lastCheckedAt: iso(p.get('lastCheckedAt')),
  lastEpisodeAt: iso(p.get('lastEpisodeAt')),
  lastError: p.get('lastError'),
  ...extra
})

type ProgressRow = { positionSec: number; durationSec: number | null; finished: boolean; updatedAt: Date }

const episodeJson = (e: PodcastEpisode, progress: ProgressRow | undefined, show?: Podcast) => ({
  id: e.get('id'),
  podcastId: e.get('podcastId'),
  ...(show ? { podcastTitle: show.get('title'), podcastImageUrl: show.get('imageUrl') } : {}),
  title: e.get('title'),
  description: e.get('description'),
  publishedAt: iso(e.get('publishedAt')),
  durationSec: e.get('durationSec'),
  season: e.get('season'),
  episode: e.get('episode'),
  episodeType: e.get('episodeType'),
  imageUrl: e.get('imageUrl'),
  link: e.get('link'),
  chaptersUrl: e.get('chaptersUrl'),
  transcriptUrl: e.get('transcriptUrl'),
  explicit: e.get('explicit'),
  people: e.get('people'),
  video: /^video\//i.test((e.get('enclosureType') as string | null) ?? ''),
  status: e.get('status'),
  error: e.get('error'),
  downloaded: e.get('status') === 'downloaded',
  size: e.get('fileSize') ?? e.get('enclosureSize'),
  audioUrl: `/api/v2/podcasts/episodes/${e.get('id')}/audio`,
  progress: progress
    ? { positionSec: progress.positionSec, durationSec: progress.durationSec, finished: progress.finished, updatedAt: iso(progress.updatedAt) }
    : null
})

async function progressFor(uid: string, episodeIds: string[]) {
  const map = new Map<string, ProgressRow>()
  for (let i = 0; i < episodeIds.length; i += 500) {
    const rows = await PodcastProgress.findAll({ where: { userId: uid, episodeId: { [Op.in]: episodeIds.slice(i, i + 500) } } })
    for (const r of rows) map.set(r.get('episodeId') as string, r.get() as ProgressRow)
  }
  return map
}

/** A follower's own arrangement of a show. */
const mineJson = (s: PodcastSubscription | null | undefined) => ({ folder: (s?.get('folder') as string | null) ?? null, priority: !!s?.get('priority'), oldestFirst: !!s?.get('oldestFirst') })

/** Shows anyone may see, and this person's private ones. */
const openTo = (uid: string) => ({ ownerId: { [Op.or]: [null, uid] } })

/** Leaves the episodes this person has not finished. */
function unfinishedBy(uid: string) {
  const db = Podcast.sequelize as Sequelize
  const c = (n: string) => db.getQueryInterface().quoteIdentifier(n)
  return db.literal(`NOT EXISTS (SELECT 1 FROM ${c('podcast_progress')} pp WHERE pp.${c('episodeId')} = ${c('PodcastEpisode')}.${c('id')} AND pp.${c('userId')} = ${db.escape(uid)} AND pp.${c('finished')} = ${db.escape(true as never)})`)
}

async function enabledFor(uid: string) {
  const pref = await PodcastPreference.findByPk(uid)
  return pref ? (pref.get('enabled') as boolean) : true
}

const num = (v: unknown, name: string, min: number, max: number) => {
  const n = Number(v)
  if (!Number.isInteger(n) || n < min || n > max) throw bad(`${name} must be a whole number from ${min} to ${max}`)
  return n
}

/** Podcasts: /api/v2/podcasts. Shows are shared on the server; subscriptions and places are each person's own. */
export function podcastsRouter(options: { queue?: JobQueue } = {}): Router {
  const r = express.Router()
  r.use('/podcasts', requireUser)
  // Podcasts carry no age ratings, so kids mode leaves them out altogether.
  r.use('/podcasts', (req, res, next) => (req.user!.get('kidsMode') ? void res.status(403).json({ error: 'Turn off kids mode first' }) : next()))
  const sequelize = () => Podcast.sequelize as Sequelize

  const queue = () => {
    if (!options.queue) throw bad('The job queue is not running')
    return options.queue
  }

  // Each person's choice to show podcasts in their menus.
  r.get(
    '/podcasts/preferences',
    wrap(async (req, res) => {
      res.json({ enabled: await enabledFor(userId(req)) })
    })
  )
  r.put(
    '/podcasts/preferences',
    express.json(),
    wrap(async (req, res) => {
      const enabled = (req.body ?? {}).enabled
      if (typeof enabled !== 'boolean') throw bad('enabled must be true or false')
      await PodcastPreference.upsert({ userId: userId(req), enabled, updatedAt: new Date() })
      res.json({ enabled })
    })
  )

  // Server-wide search settings, for admins.
  r.get(
    '/podcasts/settings',
    wrap(async (req, res) => {
      if (role(req) !== 'admin') throw forbidden('Admins only')
      res.json(await directorySettings())
    })
  )
  r.put(
    '/podcasts/settings',
    express.json(),
    wrap(async (req, res) => {
      if (role(req) !== 'admin') throw forbidden('Admins only')
      res.json(await saveDirectorySettings(req.body ?? {}))
    })
  )

  r.get(
    '/podcasts/search',
    wrap(async (req, res) => {
      const q = typeof req.query.q === 'string' ? req.query.q : ''
      let found
      try {
        found = await searchPodcasts(q, Number(req.query.limit ?? 25) || 25)
      } catch (err) {
        return void res.status(502).json({ error: (err as Error).message })
      }
      const subscribed = new Set<string>()
      const known = new Map<string, string>()
      if (found.results.length) {
        const hashes = found.results.map((s) => feedKey(s.feedUrl))
        const shows = await Podcast.findAll({ attributes: ['id', 'feedHash'], where: { feedHash: { [Op.in]: hashes } } })
        for (const s of shows) known.set(s.get('feedHash') as string, s.get('id') as string)
        const subs = shows.length ? await PodcastSubscription.findAll({ where: { userId: userId(req), podcastId: { [Op.in]: shows.map((s) => s.get('id') as string) } } }) : []
        for (const s of subs) subscribed.add(s.get('podcastId') as string)
      }
      res.json({
        directory: found.directory,
        results: found.results.map((s) => {
          const id = known.get(feedKey(s.feedUrl)) ?? null
          return { ...s, podcastId: id, subscribed: !!id && subscribed.has(id) }
        })
      })
    })
  )

  // OPML: the person's subscriptions out, a subscription list from another app in.
  r.get(
    '/podcasts/opml',
    wrap(async (req, res) => {
      const subs = await PodcastSubscription.findAll({ attributes: ['podcastId'], where: { userId: userId(req) } })
      const shows = subs.length ? await Podcast.findAll({ where: { id: { [Op.in]: subs.map((s) => s.get('podcastId') as string) } }, order: [['title', 'ASC']] }) : []
      res.type('text/x-opml; charset=utf-8')
      res.set('Content-Disposition', 'attachment; filename="podcasts.opml"')
      res.send(buildOpml(shows.map((s) => ({ title: s.get('title') as string, feedUrl: s.get('feedUrl') as string, siteUrl: s.get('siteUrl') as string | null }))))
    })
  )
  r.post(
    '/podcasts/opml',
    express.json({ limit: '5mb' }),
    express.text({ type: ['text/*', 'application/xml', 'application/x-opml', 'application/octet-stream'], limit: '5mb' }),
    wrap(async (req, res) => {
      needMember(req)
      const xml = typeof req.body === 'string' ? req.body : typeof req.body?.opml === 'string' ? req.body.opml : ''
      if (!xml.trim()) throw bad('Send the OPML file')
      let feeds
      try {
        feeds = parseOpml(xml)
      } catch (err) {
        throw bad((err as Error).message)
      }
      if (!feeds.length) throw bad('No podcast feeds in that file')
      if (feeds.length > 2000) throw bad('That file lists more than 2,000 feeds')
      const autoDownload = req.body?.autoDownload === true
      const report = { added: 0, existing: 0, failed: [] as { feedUrl: string; error: string }[] }
      for (const f of feeds) {
        try {
          // Feeds are read by the check job, so a big list doesn't hold up the request.
          const { created } = await subscribe(sequelize(), userId(req), { feedUrl: f.feedUrl, autoDownload, check: false })
          if (created) report.added++
          else report.existing++
        } catch (err) {
          report.failed.push({ feedUrl: f.feedUrl, error: (err as Error).message })
        }
      }
      if (report.added && options.queue) await options.queue.enqueue(PODCAST_REFRESH_JOB, {})
      res.status(report.added ? 201 : 200).json(report)
    })
  )

  // Newest episodes across the person's subscriptions.
  r.get(
    '/podcasts/episodes/recent',
    wrap(async (req, res) => {
      const uid = userId(req)
      const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 30) || 30))
      const subs = await PodcastSubscription.findAll({ attributes: ['podcastId', 'priority'], where: { userId: uid } })
      const ids = subs.map((s) => s.get('podcastId') as string)
      if (!ids.length) return void res.json({ episodes: [] })
      const shows = new Map((await Podcast.findAll({ where: { id: { [Op.in]: ids } } })).map((p) => [p.get('id') as string, p]))
      const newest = (of: string[]) =>
        PodcastEpisode.findAll({
          where: { podcastId: { [Op.in]: of }, status: { [Op.ne]: 'ignored' } },
          order: [
            ['publishedAt', 'DESC'],
            ['id', 'ASC']
          ],
          limit: limit * 2
        })
      // Priority shows come before the rest, each newest first.
      const first = subs.filter((s) => s.get('priority')).map((s) => s.get('podcastId') as string)
      const rest = ids.filter((id) => !first.includes(id))
      const episodes = [...(first.length ? await newest(first) : []), ...(rest.length ? await newest(rest) : [])]
      const progress = await progressFor(uid, episodes.map((e) => e.get('id') as string))
      // Finished episodes drop off unless asked for.
      const keepFinished = req.query.finished === '1'
      const list = episodes.filter((e) => keepFinished || !progress.get(e.get('id') as string)?.finished).slice(0, limit)
      res.json({ episodes: list.map((e) => episodeJson(e, progress.get(e.get('id') as string), shows.get(e.get('podcastId') as string))) })
    })
  )

  // Episodes the person has started and not finished, most recent first.
  r.get(
    '/podcasts/episodes/in-progress',
    wrap(async (req, res) => {
      const uid = userId(req)
      const rows = await PodcastProgress.findAll({ where: { userId: uid, finished: false, positionSec: { [Op.gt]: 0 } }, order: [['updatedAt', 'DESC']], limit: 20 })
      if (!rows.length) return void res.json({ episodes: [] })
      const byId = new Map(rows.map((r) => [r.get('episodeId') as string, r.get() as ProgressRow]))
      const episodes = await PodcastEpisode.findAll({ where: { id: { [Op.in]: [...byId.keys()] } } })
      const shows = new Map((await Podcast.findAll({ where: { id: { [Op.in]: [...new Set(episodes.map((e) => e.get('podcastId') as string))] } } })).map((p) => [p.get('id') as string, p]))
      const order = [...byId.keys()]
      episodes.sort((a, b) => order.indexOf(a.get('id') as string) - order.indexOf(b.get('id') as string))
      res.json({ episodes: episodes.map((e) => episodeJson(e, byId.get(e.get('id') as string), shows.get(e.get('podcastId') as string))) })
    })
  )

  const episodeOf = async (req: Request) => {
    const id = String(req.params.id)
    const e = UUID.test(id) ? await PodcastEpisode.findByPk(id) : null
    return e && (await Podcast.count({ where: { id: e.get('podcastId') as string, ...openTo(userId(req)) } })) ? e : null
  }

  r.get(
    '/podcasts/episodes/:id',
    wrap(async (req, res) => {
      const e = await episodeOf(req)
      if (!e) return void res.status(404).json({ error: 'Episode not found' })
      const show = await Podcast.findByPk(e.get('podcastId') as string)
      const progress = await progressFor(userId(req), [e.get('id') as string])
      res.json(episodeJson(e, progress.get(e.get('id') as string), show ?? undefined))
    })
  )

  // The episode's audio: the downloaded file, or the feed's own file when not downloaded.
  r.get(
    '/podcasts/episodes/:id/audio',
    wrap(async (req, res) => {
      const e = await episodeOf(req)
      if (!e) return void res.status(404).json({ error: 'Episode not found' })
      const file = e.get('filePath') as string | null
      if (e.get('status') === 'downloaded' && file && existsSync(file)) {
        res.type(episodeMime(file))
        return void res.sendFile(file, { dotfiles: 'allow', headers: { 'Cache-Control': 'private, max-age=3600' } })
      }
      const url = e.get('enclosureUrl') as string | null
      if (!url) return void res.status(404).json({ error: 'The feed gives no audio file for this episode' })
      const show = await Podcast.findByPk(e.get('podcastId') as string)
      if (show?.get('login')) return void (await relayAudio(show, url, req, res))
      res.redirect(302, url)
    })
  )

  // Fetched from the show's site when asked for, and kept for a day.
  r.get(
    '/podcasts/episodes/:id/chapters',
    wrap(async (req, res) => {
      const e = await episodeOf(req)
      if (!e) return void res.status(404).json({ error: 'Episode not found' })
      res.json({ chapters: await episodeChapters(e) })
    })
  )
  r.get(
    '/podcasts/episodes/:id/transcript',
    wrap(async (req, res) => {
      const e = await episodeOf(req)
      if (!e) return void res.status(404).json({ error: 'Episode not found' })
      try {
        res.json({ cues: await episodeTranscript(e) })
      } catch (err) {
        res.status(502).json({ error: (err as Error).message })
      }
    })
  )

  r.post(
    '/podcasts/episodes/:id/download',
    wrap(async (req, res) => {
      needMember(req)
      const e = await episodeOf(req)
      if (!e) return void res.status(404).json({ error: 'Episode not found' })
      if (e.get('status') === 'downloaded' && existsSync(e.get('filePath') as string)) return void res.json({ status: 'downloaded' })
      // A file that went missing from the folder can be downloaded again.
      if (e.get('status') === 'downloaded') {
        e.set({ status: 'new', filePath: null })
        await e.save()
      }
      const queued = await queueEpisodes(queue(), [e.get('id') as string])
      res.status(202).json({ status: queued.length ? 'queued' : e.get('status') })
    })
  )

  r.delete(
    '/podcasts/episodes/:id/download',
    wrap(async (req, res) => {
      needMember(req)
      const e = await episodeOf(req)
      if (!e) return void res.status(404).json({ error: 'Episode not found' })
      await removeDownload(e)
      res.status(204).end()
    })
  )

  // Ignore: auto-download leaves the episode alone, and it drops off the new-episodes list.
  r.post(
    '/podcasts/episodes/:id/ignore',
    express.json(),
    wrap(async (req, res) => {
      needMember(req)
      const e = await episodeOf(req)
      if (!e) return void res.status(404).json({ error: 'Episode not found' })
      const ignore = (req.body ?? {}).ignored !== false
      if (ignore && ['new', 'failed', 'removed'].includes(e.get('status') as string)) e.set('status', 'ignored')
      if (!ignore && e.get('status') === 'ignored') e.set('status', 'new')
      await e.save()
      res.json({ status: e.get('status') })
    })
  )

  r.post(
    '/podcasts/episodes/:id/progress',
    express.json(),
    wrap(async (req, res) => {
      const e = await episodeOf(req)
      if (!e) return void res.status(404).json({ error: 'Episode not found' })
      const b = (req.body ?? {}) as { positionSec?: unknown; durationSec?: unknown; finished?: unknown; device?: unknown }
      const position = b.positionSec === undefined ? 0 : Number(b.positionSec)
      if (!Number.isFinite(position) || position < 0) throw bad('positionSec must be a number of seconds')
      const duration = b.durationSec == null ? null : Number(b.durationSec)
      if (duration !== null && (!Number.isFinite(duration) || duration < 0)) throw bad('durationSec must be a number of seconds')
      const finished = b.finished === true
      const uid = userId(req)
      const row = await PodcastProgress.findOne({ where: { userId: uid, episodeId: e.get('id') } })
      const values = {
        positionSec: finished && b.positionSec === undefined ? 0 : position,
        durationSec: duration ?? (row?.get('durationSec') as number | null) ?? (e.get('durationSec') as number | null),
        finished,
        device: typeof b.device === 'string' ? b.device.slice(0, 120) : null,
        updatedAt: new Date()
      }
      if (!row) {
        await PodcastProgress.create({ userId: uid, episodeId: e.get('id'), ...values })
      } else if (finished) {
        await row.update(values)
      } else {
        // A playback heartbeat can arrive after the user marks this episode played.
        // Only the explicit DELETE action resets a completed episode.
        const id = row.get('id') as string
        const [updated] = await PodcastProgress.update(values, { where: { id, finished: false } })
        if (!updated) {
          const stored = await PodcastProgress.findByPk(id)
          if (stored) {
            res.json({ positionSec: stored.get('positionSec'), durationSec: stored.get('durationSec'), finished: stored.get('finished') })
            return
          }
        }
      }
      // A finished episode may now be due for removal under the show's keep rules.
      if (finished) await applyRetention(e.get('podcastId') as string)
      res.json({ positionSec: values.positionSec, durationSec: values.durationSec, finished })
    })
  )

  r.delete(
    '/podcasts/episodes/:id/progress',
    wrap(async (req, res) => {
      const e = await episodeOf(req)
      if (!e) return void res.status(404).json({ error: 'Episode not found' })
      await PodcastProgress.destroy({ where: { userId: userId(req), episodeId: e.get('id') } })
      res.status(204).end()
    })
  )

  // Accounts elsewhere that this person's podcasts are kept in step with.
  const accountJson = (a: PodcastSyncAccount) => ({ id: a.get('id'), kind: a.get('kind'), server: a.get('server'), username: a.get('username'), lastSyncedAt: iso(a.get('lastSyncedAt')), lastError: a.get('lastError') ?? null })
  const accountOf = async (req: Request) => {
    const id = String(req.params.id)
    return UUID.test(id) ? PodcastSyncAccount.findOne({ where: { id, userId: userId(req) } }) : null
  }
  r.get(
    '/podcasts/sync/accounts',
    wrap(async (req, res) => {
      res.json({ accounts: (await PodcastSyncAccount.findAll({ where: { userId: userId(req) }, order: [['createdAt', 'ASC']] })).map(accountJson) })
    })
  )
  r.post(
    '/podcasts/sync/accounts',
    express.json(),
    wrap(async (req, res) => {
      const account = await addSyncAccount(req.user!, (req.body ?? {}) as Record<string, unknown>)
      const report = await syncAccount(sequelize(), account.get('id') as string, { queue: options.queue }).catch(() => null)
      await account.reload()
      res.status(201).json({ ...accountJson(account), report })
    })
  )
  r.post(
    '/podcasts/sync/accounts/:id/sync',
    wrap(async (req, res) => {
      const account = await accountOf(req)
      if (!account) return void res.status(404).json({ error: 'Account not found' })
      const report = await syncAccount(sequelize(), account.get('id') as string, { queue: options.queue })
      await account.reload()
      res.json({ ...accountJson(account), report })
    })
  )
  // Ends the syncing. What is followed stays, here and there.
  r.delete(
    '/podcasts/sync/accounts/:id',
    wrap(async (req, res) => {
      const account = await accountOf(req)
      if (!account) return void res.status(404).json({ error: 'Account not found' })
      await account.destroy()
      res.status(204).end()
    })
  )

  // The person's shows; ?all=1 lists every show on the server, to find ones others follow.
  r.get(
    '/podcasts',
    wrap(async (req, res) => {
      const uid = userId(req)
      const mine = new Map((await PodcastSubscription.findAll({ where: { userId: uid } })).map((s) => [s.get('podcastId') as string, s]))
      const all = req.query.all === '1'
      const shows = all || mine.size ? await Podcast.findAll({ where: { ...openTo(uid), ...(all ? {} : { id: { [Op.in]: [...mine.keys()] } }) }, order: [['title', 'ASC'], ['id', 'ASC']] }) : []
      const ids = shows.map((s) => s.get('id') as string)
      // Unplayed counts: episodes minus the ones this person finished.
      const totals = new Map<string, number>()
      const downloaded = new Map<string, number>()
      const finished = new Map<string, number>()
      if (ids.length) {
        const db = sequelize()
        const counts = (await PodcastEpisode.findAll({
          attributes: ['podcastId', 'status', [db.fn('COUNT', db.col('id')), 'n']],
          where: { podcastId: { [Op.in]: ids }, status: { [Op.ne]: 'ignored' } },
          group: ['podcastId', 'status'],
          raw: true
        })) as unknown as { podcastId: string; status: string; n: number | string }[]
        for (const c of counts) {
          totals.set(c.podcastId, (totals.get(c.podcastId) ?? 0) + Number(c.n))
          if (c.status === 'downloaded') downloaded.set(c.podcastId, Number(c.n))
        }
        const done = (await PodcastProgress.findAll({ attributes: ['episodeId'], where: { userId: uid, finished: true }, raw: true })) as unknown as { episodeId: string }[]
        const doneIds = done.map((d) => d.episodeId)
        for (let i = 0; i < doneIds.length; i += 500) {
          const rows = (await PodcastEpisode.findAll({
            attributes: ['podcastId', [db.fn('COUNT', db.col('id')), 'n']],
            where: { id: { [Op.in]: doneIds.slice(i, i + 500) }, podcastId: { [Op.in]: ids }, status: { [Op.ne]: 'ignored' } },
            group: ['podcastId'],
            raw: true
          })) as unknown as { podcastId: string; n: number | string }[]
          for (const d of rows) finished.set(d.podcastId, (finished.get(d.podcastId) ?? 0) + Number(d.n))
        }
      }
      res.json({
        enabled: await enabledFor(uid),
        podcasts: shows.map((s) => {
          const id = s.get('id') as string
          return showJson(s, { subscribed: mine.has(id), mine: mineJson(mine.get(id)), episodes: totals.get(id) ?? 0, unplayed: Math.max(0, (totals.get(id) ?? 0) - (finished.get(id) ?? 0)), downloaded: downloaded.get(id) ?? 0 })
        })
      })
    })
  )

  // Subscribes to a feed, adding the show when it is new to the server.
  r.post(
    '/podcasts',
    express.json(),
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { feedUrl?: unknown; libraryId?: unknown; autoDownload?: unknown; login?: unknown; private?: unknown }
      const { url: feedUrl, login } = splitLogin(cleanFeedUrl(b.feedUrl), b.login)
      const existing = !login && b.private !== true && await Podcast.findOne({ where: { feedHash: feedKey(feedUrl) } })
      // Anyone can follow a show already here; only members make the server fetch a new feed.
      if (!existing) needMember(req)
      let libraryId: string | null = null
      if (typeof b.libraryId === 'string' && b.libraryId) {
        if (!UUID.test(b.libraryId) || !(await Library.findByPk(b.libraryId))) throw bad('Unknown library')
        libraryId = b.libraryId
      }
      const { podcast, created, result } = await subscribe(sequelize(), userId(req), { feedUrl, login, private: b.private === true, libraryId, autoDownload: b.autoDownload === true })
      if (result?.toDownload.length && options.queue) await queueEpisodes(options.queue, result.toDownload)
      const episodes = await PodcastEpisode.count({ where: { podcastId: podcast.get('id') } })
      res.status(created ? 201 : 200).json(showJson(podcast, { subscribed: true, episodes, unplayed: episodes, downloaded: 0, created }))
    })
  )

  const showOf = async (req: Request) => {
    const id = String(req.params.id)
    return UUID.test(id) ? Podcast.findOne({ where: { id, ...openTo(userId(req)) } }) : null
  }

  r.get(
    '/podcasts/:id',
    wrap(async (req, res) => {
      const show = await showOf(req)
      if (!show) return void res.status(404).json({ error: 'Show not found' })
      const uid = userId(req)
      const limit = Math.min(500, Math.max(1, Number(req.query.limit ?? 100) || 100))
      const offset = Math.max(0, Number(req.query.offset ?? 0) || 0)
      const where: Record<string | symbol, unknown> = { podcastId: show.get('id') }
      if (typeof req.query.q === 'string' && req.query.q.trim()) where.title = { [Op.like]: `%${req.query.q.trim().slice(0, 100).replace(/[%_]/g, '')}%` }
      if (req.query.filter === 'downloaded') where.status = 'downloaded'
      if (req.query.filter === 'unplayed') {
        where.status = { [Op.ne]: 'ignored' }
        where[Op.and] = unfinishedBy(uid)
      }
      if (req.query.season !== undefined) where.season = num(req.query.season, 'season', 0, 1_000_000)
      const sub = await PodcastSubscription.findOne({ where: { userId: uid, podcastId: show.get('id') } })
      const oldest = req.query.order ? req.query.order === 'oldest' : !!sub?.get('oldestFirst')
      const seasons = (await PodcastEpisode.findAll({ attributes: ['season'], where: { podcastId: show.get('id'), season: { [Op.ne]: null } }, group: ['season'], order: [['season', 'ASC']], raw: true })) as unknown as { season: number }[]
      const total = await PodcastEpisode.count({ where })
      const episodes = await PodcastEpisode.findAll({
        where,
        order: [
          ['publishedAt', oldest ? 'ASC' : 'DESC'],
          ['id', 'ASC']
        ],
        offset,
        limit
      })
      const progress = await progressFor(uid, episodes.map((e) => e.get('id') as string))
      const subscribers = await PodcastSubscription.count({ where: { podcastId: show.get('id') } })
      res.json({ ...showJson(show, { subscribed: !!sub, mine: mineJson(sub), seasons: seasons.map((s) => s.season), subscribers, folder: role(req) === 'admin' ? show.get('folder') : undefined }), total, episodes: episodes.map((e) => episodeJson(e, progress.get(e.get('id') as string), show)) })
    })
  )

  r.patch(
    '/podcasts/:id',
    express.json(),
    wrap(async (req, res) => {
      needMember(req)
      const show = await showOf(req)
      if (!show) return void res.status(404).json({ error: 'Show not found' })
      const b = (req.body ?? {}) as Record<string, unknown>
      const wasAuto = show.get('autoDownload') as boolean
      if (b.autoDownload !== undefined) show.set('autoDownload', b.autoDownload === true)
      if (b.removePlayed !== undefined) show.set('removePlayed', b.removePlayed === true)
      if (b.keepEpisodes !== undefined) show.set('keepEpisodes', num(b.keepEpisodes, 'keepEpisodes', 0, 10000))
      if (b.keepDays !== undefined) show.set('keepDays', num(b.keepDays, 'keepDays', 0, 36500))
      if (b.rules !== undefined) show.set('rules', cleanRules(b.rules))
      if (b.checkEveryMinutes !== undefined) {
        show.set('checkEveryMinutes', num(b.checkEveryMinutes, 'checkEveryMinutes', 15, 10080))
        show.set('nextCheckAt', new Date(Date.now() + (show.get('checkEveryMinutes') as number) * 60_000))
      }
      if (b.libraryId !== undefined) {
        if (b.libraryId !== null && (typeof b.libraryId !== 'string' || !UUID.test(b.libraryId) || !(await Library.findByPk(b.libraryId)))) throw bad('Unknown library')
        // Later downloads go to the new library's folder; earlier ones stay where they are.
        if (b.libraryId !== show.get('libraryId')) show.set({ libraryId: b.libraryId, folder: null })
      }
      await show.save()
      // Turning auto-download on fetches the latest episode now rather than waiting for the next one.
      if (!wasAuto && show.get('autoDownload') && options.queue) {
        const latest = await PodcastEpisode.findOne({ where: { podcastId: show.get('id') }, order: [['publishedAt', 'DESC']] })
        if (latest && latest.get('status') === 'new') await queueEpisodes(options.queue, [latest.get('id') as string])
      }
      const removed = await applyRetention(show.get('id') as string)
      res.json(showJson(show, { removed }))
    })
  )

  r.post(
    '/podcasts/:id/refresh',
    wrap(async (req, res) => {
      const show = await showOf(req)
      if (!show) return void res.status(404).json({ error: 'Show not found' })
      let result
      try {
        result = await refreshPodcast(sequelize(), show.get('id') as string, { force: true })
      } catch (err) {
        return void res.status(502).json({ error: (err as Error).message })
      }
      const queued = options.queue ? await queueEpisodes(options.queue, result.toDownload) : []
      res.json({ found: result.found, queued: queued.length })
    })
  )

  r.put(
    '/podcasts/:id/subscription',
    wrap(async (req, res) => {
      const show = await showOf(req)
      if (!show) return void res.status(404).json({ error: 'Show not found' })
      const created = await follow(userId(req), show)
      res.status(created ? 201 : 200).json({ subscribed: true })
    })
  )

  // How much of each episode's start and end this person skips, in seconds.
  const skipsJson = (sub: PodcastSubscription | null) => ({ start: (sub?.get('skipStart') as number | null) ?? 0, end: (sub?.get('skipEnd') as number | null) ?? 0 })
  r.get(
    '/podcasts/:id/skips',
    wrap(async (req, res) => {
      const show = await showOf(req)
      if (!show) return void res.status(404).json({ error: 'Show not found' })
      res.json(skipsJson(await PodcastSubscription.findOne({ where: { userId: userId(req), podcastId: show.get('id') } })))
    })
  )
  r.put(
    '/podcasts/:id/skips',
    express.json(),
    wrap(async (req, res) => {
      const show = await showOf(req)
      if (!show) return void res.status(404).json({ error: 'Show not found' })
      const sub = await PodcastSubscription.findOne({ where: { userId: userId(req), podcastId: show.get('id') } })
      if (!sub) throw bad('Follow this show first')
      const body = (req.body ?? {}) as Record<string, unknown>
      await sub.update({ skipStart: num(body.start, 'start', 0, 600), skipEnd: num(body.end, 'end', 0, 600) })
      res.json(skipsJson(sub))
    })
  )

  // The folder a person keeps a show in, whether it comes first, and which end it is listed from.
  r.put(
    '/podcasts/:id/mine',
    express.json(),
    wrap(async (req, res) => {
      const show = await showOf(req)
      if (!show) return void res.status(404).json({ error: 'Show not found' })
      const sub = await PodcastSubscription.findOne({ where: { userId: userId(req), podcastId: show.get('id') } })
      if (!sub) throw bad('Follow this show first')
      const b = (req.body ?? {}) as Record<string, unknown>
      if (b.folder !== undefined) {
        if (b.folder !== null && (typeof b.folder !== 'string' || b.folder.trim().length > 80)) throw bad('folder must be a name of up to 80 letters')
        sub.set('folder', (b.folder as string | null)?.trim() || null)
      }
      for (const key of ['priority', 'oldestFirst']) if (b[key] !== undefined) sub.set(key, b[key] === true)
      await sub.save()
      res.json(mineJson(sub))
    })
  )

  // Marks every episode as played, or one and all those that came out before it.
  r.post(
    '/podcasts/:id/played',
    express.json(),
    wrap(async (req, res) => {
      const show = await showOf(req)
      if (!show) return void res.status(404).json({ error: 'Show not found' })
      const uid = userId(req)
      const podcastId = show.get('id') as string
      const where: Record<string | symbol, unknown> = { podcastId, [Op.and]: unfinishedBy(uid) }
      const through = (req.body ?? {}).through as unknown
      if (through !== undefined) {
        const last = typeof through === 'string' && UUID.test(through) ? await PodcastEpisode.findOne({ where: { id: through, podcastId } }) : null
        if (!last) throw bad('That episode is not in this show')
        const at = last.get('publishedAt') as Date | null
        where[Op.or] = [{ id: through }, ...(at ? [{ publishedAt: { [Op.lt]: at } }] : [])]
      }
      const episodes = await PodcastEpisode.findAll({ attributes: ['id', 'durationSec'], where })
      const updatedAt = new Date()
      for (let i = 0; i < episodes.length; i += 200) {
        const some = episodes.slice(i, i + 200)
        const started = new Set((await PodcastProgress.findAll({ attributes: ['episodeId'], where: { userId: uid, episodeId: { [Op.in]: some.map((e) => e.get('id') as string) } } })).map((p) => p.get('episodeId') as string))
        if (started.size) await PodcastProgress.update({ finished: true, positionSec: 0, updatedAt }, { where: { userId: uid, episodeId: { [Op.in]: [...started] } } })
        await PodcastProgress.bulkCreate(some.filter((e) => !started.has(e.get('id') as string)).map((e) => ({ userId: uid, episodeId: e.get('id'), durationSec: e.get('durationSec'), positionSec: 0, finished: true, updatedAt })))
      }
      if (episodes.length) await applyRetention(podcastId)
      res.json({ marked: episodes.length })
    })
  )

  // Unsubscribing keeps the show and its downloads for anyone else who follows it.
  r.delete(
    '/podcasts/:id/subscription',
    wrap(async (req, res) => {
      const show = await showOf(req)
      if (!show) return void res.status(404).json({ error: 'Show not found' })
      await unfollow(userId(req), show)
      res.status(204).end()
    })
  )

  // Removes the show for everyone. ?files=1 deletes its downloaded episodes from the folder too.
  r.delete(
    '/podcasts/:id',
    wrap(async (req, res) => {
      const show = await showOf(req)
      if (!show) return void res.status(404).json({ error: 'Show not found' })
      if (role(req) !== 'admin' && show.get('ownerId') !== userId(req)) throw forbidden('Admins only')
      await deletePodcast(show.get('id') as string, { files: req.query.files === '1' })
      res.status(204).end()
    })
  )

  return r
}
