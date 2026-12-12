import express, { type Request, type Response, type Router } from 'express'
import { Op } from 'sequelize'
import { canSeeWork, requestAccess } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { cleanRead, cleanStatePatch, journalFor, readJson, setState, stateJson, upsertRead } from '../journal/service.js'
import { cleanZone, goalsWithProgress, readingStats, yearInReview } from '../journal/stats.js'
import { Edition, GOAL_METRICS, Holding, Read, ReadingGoal, ReadingSession, User, Work, WorkUserState } from '../model/index.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response) => {
    fn(req, res).catch((err) => {
      if (err instanceof Error && err.name === 'BadInput') return void res.status(400).json({ error: err.message })
      if (err instanceof Error && err.name === 'SequelizeValidationError') return void res.status(400).json({ error: err.message.replace(/^Validation error: /, '') })
      console.error(err)
      if (!res.headersSent) res.status(500).json({ error: 'Server error' })
    })
  }
const bad = (message: string) => Object.assign(new Error(message), { name: 'BadInput' })
const me = (req: Request) => req.user!.get('id') as string

/**
 * Each person's reading journal: /api/v2/journal. Status, rating, review and favourite per book,
 * read-throughs with dates, sittings, stats, a year in review and goals.
 */
export function journalRouter(): Router {
  const r = express.Router()
  r.use('/journal', express.json({ limit: '256kb' }), requireUser)

  const work = async (req: Request) => {
    const id = String(req.params.workId)
    // Books this person may not see are "not found", the same as everywhere else.
    return UUID.test(id) && (await canSeeWork(await requestAccess(req), id)) ? id : null
  }

  r.get(
    '/journal/works/:workId',
    wrap(async (req, res) => {
      if (!(await work(req))) return void res.status(404).json({ error: 'Not found' })
      const workId = String(req.params.workId)
      // Other people's reviews on this server, unless they keep the book private.
      const others = await WorkUserState.findAll({
        where: { workId, userId: { [Op.ne]: me(req) }, private: false, [Op.or]: [{ review: { [Op.ne]: null } }, { rating: { [Op.ne]: null } }] },
        include: [{ model: User, as: 'user', attributes: ['username'] }],
        order: [['updatedAt', 'DESC']],
        limit: 50
      })
      res.json({
        ...(await journalFor(me(req), workId)),
        others: others.map((s) => ({
          username: (s.get('user') as User | undefined)?.get('username') ?? null,
          rating: s.get('rating'),
          review: s.get('review'),
          reviewSpoilers: !!s.get('reviewSpoilers'),
          at: s.get('updatedAt')
        }))
      })
    })
  )

  r.patch(
    '/journal/works/:workId',
    wrap(async (req, res) => {
      if (!(await work(req))) return void res.status(404).json({ error: 'Not found' })
      const row = await setState(me(req), String(req.params.workId), cleanStatePatch(req.body))
      res.json(stateJson(row))
    })
  )

  r.post(
    '/journal/works/:workId/reads',
    wrap(async (req, res) => {
      if (!(await work(req))) return void res.status(404).json({ error: 'Not found' })
      const read = await upsertRead({ userId: me(req), workId: String(req.params.workId), source: 'manual', ...cleanRead(req.body) })
      res.status(201).json(readJson(read))
    })
  )

  const ownRead = async (req: Request) => {
    const id = String(req.params.id)
    return UUID.test(id) ? Read.findOne({ where: { id, userId: me(req) } }) : null
  }

  r.patch(
    '/journal/reads/:id',
    wrap(async (req, res) => {
      const read = await ownRead(req)
      if (!read) return void res.status(404).json({ error: 'Not found' })
      const merged = { outcome: read.get('outcome'), startedAt: read.get('startedAt'), finishedAt: read.get('finishedAt'), ...(req.body ?? {}) }
      await read.update(cleanRead(merged))
      res.json(readJson(read))
    })
  )

  r.delete(
    '/journal/reads/:id',
    wrap(async (req, res) => {
      const read = await ownRead(req)
      if (!read) return void res.status(404).json({ error: 'Not found' })
      await read.destroy()
      res.status(204).end()
    })
  )

  r.get(
    '/journal/sessions',
    wrap(async (req, res) => {
      const limit = Math.min(500, Math.max(1, Number(req.query.limit ?? 100) || 100))
      const where: Record<string, unknown> = { userId: me(req) }
      const workId = typeof req.query.workId === 'string' && UUID.test(req.query.workId) ? req.query.workId : null
      if (workId) {
        const holdings = await Holding.findAll({ attributes: ['id'], include: [{ model: Edition, as: 'edition', attributes: [], where: { workId } }] })
        where.holdingId = { [Op.in]: holdings.map((h) => h.get('id') as string) }
      }
      const rows = await ReadingSession.findAll({
        where,
        order: [['startedAt', 'DESC']],
        limit,
        include: [{ model: Holding, as: 'holding', attributes: ['id'], include: [{ model: Edition, as: 'edition', attributes: ['workId', 'format'], include: [{ model: Work, as: 'work', attributes: ['title'] }] }] }]
      })
      res.json({
        sessions: rows.map((s) => {
          const ed = (s.get('holding') as Holding | undefined)?.get('edition') as Edition | undefined
          return {
            id: s.get('id'),
            kind: s.get('kind'),
            device: s.get('device'),
            startedAt: s.get('startedAt'),
            endedAt: s.get('endedAt'),
            seconds: s.get('seconds'),
            fromFraction: s.get('fromFraction'),
            toFraction: s.get('toFraction'),
            workId: ed?.get('workId') ?? null,
            format: ed?.get('format') ?? null,
            title: (ed?.get('work') as Work | undefined)?.get('title') ?? null
          }
        })
      })
    })
  )

  r.delete(
    '/journal/sessions/:id',
    wrap(async (req, res) => {
      const id = String(req.params.id)
      const n = UUID.test(id) ? await ReadingSession.destroy({ where: { id, userId: me(req) } }) : 0
      if (!n) return void res.status(404).json({ error: 'Not found' })
      res.status(204).end()
    })
  )

  r.get(
    '/journal/stats',
    wrap(async (req, res) => {
      const days = Math.min(3660, Math.max(1, Number(req.query.days ?? 30) || 30))
      res.json(await readingStats(me(req), { days, tz: cleanZone(req.query.tz) }))
    })
  )

  r.get(
    '/journal/year/:year',
    wrap(async (req, res) => {
      const year = Number(req.params.year)
      if (!Number.isInteger(year) || year < 1900 || year > 3000) throw bad('year must be a four-digit year')
      res.json(await yearInReview(me(req), year, cleanZone(req.query.tz)))
    })
  )

  r.get(
    '/journal/goals',
    wrap(async (req, res) => {
      res.json({ goals: await goalsWithProgress(me(req), cleanZone(req.query.tz)) })
    })
  )

  // One goal per metric (and year, for books): setting it again changes the target.
  r.put(
    '/journal/goals',
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { metric?: unknown; year?: unknown; target?: unknown }
      if (!(GOAL_METRICS as readonly unknown[]).includes(b.metric)) throw bad(`metric must be one of ${GOAL_METRICS.join(', ')}`)
      const target = Number(b.target)
      if (!Number.isInteger(target) || target < 1 || target > 100_000) throw bad('target must be a whole number above 0')
      let year: number | null = null
      if (b.metric === 'books') {
        year = b.year === undefined ? new Date().getFullYear() : Number(b.year)
        if (!Number.isInteger(year) || year < 1900 || year > 3000) throw bad('year must be a four-digit year')
      }
      const where = { userId: me(req), metric: b.metric as string, year }
      const existing = await ReadingGoal.findOne({ where })
      const goal = existing ? await existing.update({ target }) : await ReadingGoal.create({ ...where, target })
      res.json({ id: goal.get('id'), metric: goal.get('metric'), year: goal.get('year'), target: goal.get('target') })
    })
  )

  r.delete(
    '/journal/goals/:id',
    wrap(async (req, res) => {
      const id = String(req.params.id)
      const n = UUID.test(id) ? await ReadingGoal.destroy({ where: { id, userId: me(req) } }) : 0
      if (!n) return void res.status(404).json({ error: 'Not found' })
      res.status(204).end()
    })
  )

  return r
}
