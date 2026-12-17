import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import path from 'node:path'
import express, { type Request, type Response, type Router } from 'express'
import { Op } from 'sequelize'
import { accessFor, canSeeHolding, requestAccess } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { publicUrl, wrap } from '../api/util.js'
import { sizedCover, workCover } from '../library/covers.js'
import { AudioFeed, Contributor, Edition, File, Holding, User, Work, WorkContributor } from '../model/index.js'
import { sha256 } from '../sync/devices.js'
import { sendFile } from '../sync/opds.js'

/**
 * A private podcast feed of one audiobook, so it plays in any podcast app. The address is the
 * key: it is shown once, works only while its owner may still see and download the book, and can
 * be stopped at any time.
 */

const AUDIO_MIME: Record<string, string> = { mp3: 'audio/mpeg', m4b: 'audio/mp4', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', ogg: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav' }
const mimeOf = (p: string) => AUDIO_MIME[path.extname(p).slice(1).toLowerCase()]
const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const feedBase = (req: Request, token: string) => `${publicUrl(req)}/feeds/${token}`

const audioFiles = async (holdingId: string) =>
  (await File.findAll({ where: { holdingId }, order: [['trackIndex', 'ASC'], ['path', 'ASC']] })).filter((f) => !!mimeOf(f.get('path') as string))

/** Signed-in routes: make, list and stop feeds. */
export function feedsRouter(): Router {
  const r = express.Router()
  r.use('/works/:id/feeds', express.json(), requireUser)
  r.get(
    '/works/:id/feeds',
    wrap(async (req, res) => {
      const feeds = await AudioFeed.findAll({ where: { userId: req.user!.get('id'), workId: String(req.params.id) }, order: [['createdAt', 'DESC']] })
      res.json({ feeds: feeds.map((f) => ({ id: f.get('id'), holdingId: f.get('holdingId'), createdAt: f.get('createdAt'), lastUsedAt: f.get('lastUsedAt') })) })
    })
  )
  r.post(
    '/works/:id/feeds',
    wrap(async (req, res) => {
      const access = await requestAccess(req)
      if (!access.canDownload) throw Object.assign(new Error('Downloads are turned off for this account'), { name: 'Forbidden' })
      const holdingId = String(req.body?.holdingId ?? '')
      const holding = await Holding.findByPk(holdingId, { include: [{ model: Edition, as: 'edition', attributes: ['workId', 'format'] }] })
      const edition = holding?.get('edition') as Edition | undefined
      if (!holding || edition?.get('workId') !== String(req.params.id) || !(await canSeeHolding(access, holdingId))) throw Object.assign(new Error('Not found'), { name: 'NotFound' })
      if (edition.get('format') !== 'audiobook' || !(await audioFiles(holdingId)).length) throw new Error('Only an audiobook copy with audio files can be a feed')
      const token = randomBytes(24).toString('base64url')
      const feed = await AudioFeed.create({ tokenHash: sha256(token), userId: req.user!.get('id'), workId: edition.get('workId'), holdingId })
      res.status(201).json({ id: feed.get('id'), url: `${feedBase(req, token)}/feed.xml` })
    })
  )
  r.delete(
    '/feeds/:feedId',
    requireUser,
    wrap(async (req, res) => {
      await AudioFeed.destroy({ where: { id: String(req.params.feedId), userId: req.user!.get('id') } })
      res.status(204).end()
    })
  )
  return r
}

/** The feed, its cover and its audio, for podcast apps. No sign-in: the address is the key. */
export function publicFeedsRouter(): Router {
  const r = express.Router()

  const feedFor = async (req: Request, res: Response) => {
    const feed = await AudioFeed.findOne({ where: { tokenHash: sha256(String(req.params.token)) } })
    const user = feed ? await User.findByPk(feed.get('userId') as string) : null
    // Still allowed? An account that lost the book or its downloads loses the feed with it.
    const access = user ? await accessFor(user) : null
    if (!feed || !access || !access.canDownload || !(await canSeeHolding(access, feed.get('holdingId') as string))) {
      res.status(404).type('text/plain').send('This feed has stopped')
      return null
    }
    return feed
  }

  r.get(
    '/feeds/:token/feed.xml',
    wrap(async (req, res) => {
      const feed = await feedFor(req, res)
      if (!feed) return
      await feed.update({ lastUsedAt: new Date() })
      const work = await Work.findByPk(feed.get('workId') as string)
      const authors = await WorkContributor.findAll({ where: { workId: feed.get('workId') as string, role: { [Op.in]: ['author', 'writer'] } }, include: [{ model: Contributor, as: 'contributor' }], order: [['position', 'ASC']] })
      const by = authors.map((a) => (a.get('contributor') as Contributor).get('name') as string).join(', ')
      const files = await audioFiles(feed.get('holdingId') as string)
      const base = feedBase(req, String(req.params.token))
      const title = (work?.get('title') as string) ?? 'Audiobook'
      const description = ((work?.get('description') as string | null) ?? '').replace(/<\/?(?:b|i|em|strong|span|a|small|u)\b[^>]*>/gi, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
      // Track 1 is the oldest episode, so apps that play oldest first start at the beginning.
      const start = new Date(Date.UTC(2000, 0, 1)).getTime()
      const items = files.map((f, i) => {
        const p = f.get('path') as string
        const name = files.length > 1 ? `${i + 1}. ${path.basename(p, path.extname(p))}` : title
        return (
          `<item><title>${xml(name)}</title><guid isPermaLink="false">${f.get('id')}</guid>` +
          `<pubDate>${new Date(start + i * 60_000).toUTCString()}</pubDate><itunes:episode>${i + 1}</itunes:episode>` +
          (f.get('durationSec') ? `<itunes:duration>${Math.round(Number(f.get('durationSec')))}</itunes:duration>` : '') +
          `<enclosure url="${xml(`${base}/files/${f.get('id')}${path.extname(p).toLowerCase()}`)}" length="${Number(f.get('size')) || 0}" type="${mimeOf(p)}"/></item>`
        )
      })
      res.type('application/rss+xml').send(
        `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>` +
          `<title>${xml(title)}</title><link>${xml(publicUrl(req))}</link><description>${xml(description || title)}</description>` +
          (by ? `<itunes:author>${xml(by)}</itunes:author>` : '') +
          `<itunes:image href="${xml(`${base}/cover.jpg`)}"/><image><url>${xml(`${base}/cover.jpg`)}</url><title>${xml(title)}</title><link>${xml(publicUrl(req))}</link></image>` +
          `<itunes:type>serial</itunes:type><itunes:block>Yes</itunes:block>` +
          items.join('') +
          `</channel></rss>`
      )
    })
  )

  r.get(
    '/feeds/:token/cover.jpg',
    wrap(async (req, res) => {
      const feed = await feedFor(req, res)
      if (!feed) return
      const found = await workCover(feed.get('workId') as string)
      if (!found) return void res.status(404).send('No cover')
      const cover = await sizedCover(found, 960)
      res.type(cover.type).sendFile(cover.path, { dotfiles: 'allow', headers: { 'Cache-Control': 'private, max-age=86400' } })
    })
  )

  r.get(
    '/feeds/:token/files/:file',
    wrap(async (req, res) => {
      const feed = await feedFor(req, res)
      if (!feed) return
      const fileId = String(req.params.file).replace(/\.[a-z0-9]+$/i, '')
      const file = (await audioFiles(feed.get('holdingId') as string)).find((f) => f.get('id') === fileId)
      const p = file?.get('path') as string | undefined
      if (!file || !p || !existsSync(p)) return void res.status(404).send('Not found')
      await sendFile(res, p, mimeOf(p)!)
    })
  )
  return r
}
