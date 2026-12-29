import express, { type Request, type Router } from 'express'
import { Op } from 'sequelize'
import { requireUser } from '../auth/index.js'
import { isChild, limitFor, limitsOf, saveLimits, secondsToday, withinLimits } from '../family/limits.js'
import { UUID } from '../ids.js'
import { sessionsBetween, titles, worksOfHoldings } from '../journal/stats.js'
import { ProgressEvent, Read, Sticker, User } from '../model/index.js'
import { adminOnly, wrap } from './util.js'

/** The pictures a sticker can have. */
export const STICKERS = ['⭐', '🏆', '🚀', '🦊', '🐢', '🦉', '🌈', '🎉', '📚', '💪', '🍪', '❤️']
const WEEK = 7 * 86_400_000
const MOST_BOOKS = 6

const stickerJson = (s: Sticker) => ({ id: s.get('id'), picture: s.get('picture'), note: s.get('note') ?? null, from: s.get('givenBy'), at: (s.get('createdAt') as Date).toISOString(), isNew: !s.get('seen') })
const stickersOf = async (userId: string) => (await Sticker.findAll({ where: { userId }, order: [['createdAt', 'DESC']], limit: 200 })).map(stickerJson)

/** The books someone has open: their newest place in each, until it is finished. */
async function openBooks(userId: string) {
  const events = await ProgressEvent.findAll({ where: { userId }, order: [['at', 'DESC']], limit: 300 })
  const places = new Map<string, ProgressEvent>()
  for (const e of events) if (!places.has(e.get('holdingId') as string)) places.set(e.get('holdingId') as string, e)
  const works = await worksOfHoldings([...places.keys()])
  const open = [...places].filter(([, e]) => !e.get('finished') && Number(e.get('fraction')) > 0).slice(0, MOST_BOOKS)
  const names = await titles([...new Set(open.map(([h]) => works.get(h)?.workId).filter((x): x is string => !!x))])
  return open.flatMap(([h, e]) => {
    const workId = works.get(h)?.workId
    const title = workId && names.get(workId)?.title
    return title ? [{ workId, title, fraction: Number(e.get('fraction')) }] : []
  })
}

/** Children's accounts: what they read, how long they may, and stickers for them. */
export function familyRouter(): Router {
  const r = express.Router()
  r.use(['/files', '/readalongs'], requireUser, withinLimits)

  const child = async (req: Request) => {
    const id = String(req.params.id)
    const user = UUID.test(id) ? await User.findByPk(id) : null
    return user && isChild(user) ? user : null
  }
  const none = { error: 'No child has this account. Give it an age limit first.' }

  r.get('/me/limits', requireUser, wrap(async (req, res) => void res.json(await limitFor(req.user!))))

  r.get('/stickers', requireUser, wrap(async (req, res) => void res.json({ stickers: await stickersOf(req.user!.get('id') as string) })))
  r.post(
    '/stickers/seen',
    requireUser,
    wrap(async (req, res) => {
      await Sticker.update({ seen: true }, { where: { userId: req.user!.get('id'), seen: false } })
      res.status(204).end()
    })
  )

  r.get(
    '/family',
    requireUser,
    adminOnly,
    wrap(async (_req, res) => {
      const people = (await User.findAll({ where: { maxAgeRating: { [Op.ne]: null } }, order: [['username', 'ASC']] })).filter(isChild)
      const now = new Date()
      const since = new Date(now.getTime() - WEEK)
      const children = []
      for (const p of people) {
        const id = p.get('id') as string
        const limits = await limitsOf(id)
        const week = await sessionsBetween(id, since, new Date(now.getTime() + 60_000))
        children.push({
          id,
          username: p.get('username'),
          limits,
          minutesToday: Math.round((await secondsToday(id, limits.tz, now)) / 60),
          minutesWeek: Math.round(week.reduce((n, s) => n + s.seconds, 0) / 60),
          finishedWeek: await Read.count({ where: { userId: id, outcome: 'finished', finishedAt: { [Op.gte]: since } } }),
          reading: await openBooks(id),
          stickers: await stickersOf(id)
        })
      }
      res.json({ children, pictures: STICKERS })
    })
  )

  r.put(
    '/family/:id/limits',
    requireUser,
    adminOnly,
    wrap(async (req, res) => {
      const user = await child(req)
      if (!user) return void res.status(404).json(none)
      res.json(await saveLimits(user.get('id') as string, req.body))
    })
  )

  r.post(
    '/family/:id/stickers',
    requireUser,
    adminOnly,
    wrap(async (req, res) => {
      const user = await child(req)
      if (!user) return void res.status(404).json(none)
      const { picture, note } = (req.body ?? {}) as { picture?: unknown; note?: unknown }
      if (typeof picture !== 'string' || !STICKERS.includes(picture)) throw new Error('Choose one of the stickers')
      const made = await Sticker.create({ userId: user.get('id'), givenBy: req.user!.get('username'), picture, note: typeof note === 'string' ? note.trim().slice(0, 200) || null : null })
      res.status(201).json(stickerJson(made))
    })
  )

  r.delete(
    '/family/:id/stickers/:sticker',
    requireUser,
    adminOnly,
    wrap(async (req, res) => {
      const [id, userId] = [String(req.params.sticker), String(req.params.id)]
      if (UUID.test(id) && UUID.test(userId)) await Sticker.destroy({ where: { id, userId } })
      res.status(204).end()
    })
  )
  return r
}
