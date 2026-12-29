import express, { type Request, type Router } from 'express'
import { Op } from 'sequelize'
import { canSeeWork, filterVisibleWorkIds, holdingAllowed, requestAccess } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { detailLists, detailsOf, saveDetails } from '../journal/details.js'
import { habitsOf, saveHabits } from '../journal/habits.js'
import { impressionsOf, saveImpression } from '../journal/impressions.js'
import { goalCard, seriesWithGaps, weekCard } from '../journal/cards.js'
import { estimatesFor } from '../journal/pace.js'
import { cleanRead, cleanStatePatch, journalFor, readJson, setState, stateJson, upsertRead } from '../journal/service.js'
import { lastSitting, setMood } from '../journal/sitting.js'
import { readingSpeed } from '../journal/speed.js'
import { finishPlan, logSession } from '../journal/log.js'
import { insights, isDay } from '../journal/insights.js'
import { cleanZone, dayKey, defaultPeriod, goalsWithProgress, readingStats, yearInReview } from '../journal/stats.js'
import { Edition, GOAL_METRICS, GOAL_PERIODS, Holding, Read, ReadingGoal, ReadingSession, User, Work, WorkUserState } from '../model/index.js'
import { latestEvents } from '../library/progress.js'
import { continueWorkIds, loadForList, worksJson } from './library.js'
import { wrap } from './util.js'
import { UUID } from '../ids.js'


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
      const mine = await journalFor(me(req), workId)
      res.json({
        ...mine,
        finishPlan: await finishPlan(me(req), workId, await requestAccess(req), mine.finishBy, dayKey(new Date(), cleanZone(req.query.tz))),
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

  // What a book was like: stars for its parts, moods, pace and content notes.
  r.get(
    '/journal/works/:workId/impressions',
    wrap(async (req, res) => {
      if (!(await work(req))) return void res.status(404).json({ error: 'Not found' })
      res.json(await impressionsOf(me(req), String(req.params.workId)))
    })
  )
  r.put(
    '/journal/works/:workId/impressions',
    wrap(async (req, res) => {
      if (!(await work(req))) return void res.status(404).json({ error: 'Not found' })
      res.json(await saveImpression(me(req), String(req.params.workId), req.body))
    })
  )

  // How long is left in each copy of a book, at this person's pace.
  // What this person notes about a book for themselves, and every value they have used.
  r.get(
    '/journal/works/:workId/details',
    wrap(async (req, res) => {
      const id = await work(req)
      if (!id) return void res.status(404).json({ error: 'Not found' })
      res.json(await detailsOf(me(req), id))
    })
  )
  r.put(
    '/journal/works/:workId/details',
    wrap(async (req, res) => {
      const id = await work(req)
      if (!id) return void res.status(404).json({ error: 'Not found' })
      res.json(await saveDetails(me(req), id, req.body))
    })
  )
  r.get(
    '/journal/details',
    wrap(async (req, res) => {
      const access = await requestAccess(req)
      res.json(await detailLists(me(req), async (ids) => new Set(access.unrestricted ? ids : await filterVisibleWorkIds(access, ids))))
    })
  )

  // Reminders to read, and the days that don't break a streak.
  r.get(
    '/journal/habits',
    wrap(async (req, res) => {
      res.json(await habitsOf(me(req)))
    })
  )
  r.put(
    '/journal/habits',
    wrap(async (req, res) => {
      res.json(await saveHabits(me(req), req.body))
    })
  )

  r.get(
    '/journal/works/:workId/time-left',
    wrap(async (req, res) => {
      if (!(await work(req))) return void res.status(404).json({ error: 'Not found' })
      const access = await requestAccess(req)
      const copies = await Holding.findAll({ attributes: ['id', 'libraryId'], include: [{ model: Edition, as: 'edition', required: true, attributes: [], where: { workId: String(req.params.workId) } }] })
      const mine = copies.filter((h) => holdingAllowed(access, h.get('libraryId') as string | null)).map((h) => h.get('id') as string)
      const estimates = await estimatesFor(me(req), mine)
      res.json({ holdings: Object.fromEntries(estimates.map((e) => [e.holdingId, e])) })
    })
  )

  // The books this person is part way through, with what is left of each, for choosing what
  // fits the time they have.
  r.get(
    '/journal/time-to-read',
    wrap(async (req, res) => {
      const userId = me(req)
      const access = await requestAccess(req)
      const workIds = await continueWorkIds(userId, access, 30)
      const copies = workIds.length
        ? await Holding.findAll({ attributes: ['id', 'libraryId'], include: [{ model: Edition, as: 'edition', required: true, attributes: ['workId'], where: { workId: { [Op.in]: workIds } } }] })
        : []
      const mine = copies.filter((h) => holdingAllowed(access, h.get('libraryId') as string | null)).map((h) => h.get('id') as string)
      // Newest first, so each book is offered in the copy last used.
      const opened = (await latestEvents(userId, { holdingIds: mine })).filter((e) => !e.get('finished') && (e.get('fraction') as number) > 0 && (e.get('fraction') as number) < 0.999)
      opened.sort((a, b) => (b.get('at') as Date).getTime() - (a.get('at') as Date).getTime())
      const estimates = await estimatesFor(userId, opened.map((e) => e.get('holdingId') as string))
      const works = new Map((await worksJson(await loadForList(workIds), userId, access)).map((w) => [w.id as string, w]))
      const seen = new Set<string>()
      res.json({
        books: estimates.flatMap((e) => {
          const found = works.get(e.workId)
          if (!found || seen.has(e.workId)) return []
          seen.add(e.workId)
          return [{ ...e, work: found }]
        })
      })
    })
  )

  // The Home cards about someone's own reading. Books they may no longer see keep their place in
  // the counts, without a cover.
  const booksFor = async (req: Request, workIds: string[]) => worksJson(await loadForList([...new Set(workIds)]), me(req), await requestAccess(req))

  r.get(
    '/journal/cards/goal',
    wrap(async (req, res) => {
      const goal = await goalCard(me(req), cleanZone(req.query.tz))
      res.json({ goal, works: goal ? await booksFor(req, goal.workIds) : [] })
    })
  )

  r.get(
    '/journal/cards/week',
    wrap(async (req, res) => {
      const week = await weekCard(me(req), cleanZone(req.query.tz))
      res.json({ ...week, works: await booksFor(req, week.days.flatMap((d) => d.workIds)) })
    })
  )

  r.get(
    '/journal/cards/series-gaps',
    wrap(async (req, res) => {
      const series = await seriesWithGaps(me(req), await requestAccess(req))
      res.json({ series, works: await booksFor(req, series.flatMap((s) => s.places.flatMap((p) => ('workId' in p ? [p.workId] : [])))) })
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
      const merged = { outcome: read.get('outcome'), startedAt: read.get('startedAt'), finishedAt: read.get('finishedAt'), note: read.get('note'), ...(req.body ?? {}) }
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

  // Time with a print book, or kept with a timer: a sitting added by hand.
  r.post(
    '/journal/works/:workId/sessions',
    wrap(async (req, res) => {
      if (!(await work(req))) return void res.status(404).json({ error: 'Not found' })
      const s = await logSession(me(req), String(req.params.workId), await requestAccess(req), req.body)
      if (!s) return void res.status(404).json({ error: 'Not found' })
      res.status(201).json(Object.fromEntries(['id', 'kind', 'startedAt', 'endedAt', 'seconds', 'fromFraction', 'toFraction', 'pages'].map((k) => [k, s.get(k)])))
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
            mood: s.get('mood') ?? null,
            workId: ed?.get('workId') ?? null,
            format: ed?.get('format') ?? null,
            title: (ed?.get('work') as Work | undefined)?.get('title') ?? null
          }
        })
      })
    })
  )

  r.get(
    '/journal/speed',
    wrap(async (req, res) => res.json(await readingSpeed(me(req))))
  )

  // The sitting a reader just closed, to sum it up.
  r.get(
    '/journal/sitting',
    wrap(async (req, res) => res.json({ sitting: await lastSitting(me(req), req.query.holdingId) }))
  )

  r.put(
    '/journal/sessions/:id/mood',
    wrap(async (req, res) => {
      if (!(await setMood(me(req), String(req.params.id), req.body?.mood))) return void res.status(404).json({ error: 'Not found' })
      res.status(204).end()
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
    '/journal/insights',
    wrap(async (req, res) => {
      const { from, to } = req.query
      if (!isDay(from) || !isDay(to)) throw bad('from and to must be days, as YYYY-MM-DD')
      if (from > to || Date.parse(to) - Date.parse(from) > 3660 * 86_400_000) throw bad('from must come before to, by ten years at most')
      res.json(await insights(me(req), { from, to, tz: cleanZone(req.query.tz) }))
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

  // One goal per metric and period (and year, for yearly books): setting it again changes the target.
  r.put(
    '/journal/goals',
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { metric?: unknown; period?: unknown; year?: unknown; target?: unknown }
      if (!(GOAL_METRICS as readonly unknown[]).includes(b.metric)) throw bad(`metric must be one of ${GOAL_METRICS.join(', ')}`)
      const target = Number(b.target)
      if (!Number.isInteger(target) || target < 1 || target > 100_000) throw bad('target must be a whole number above 0')
      const usual = defaultPeriod(b.metric as string)
      const period = b.period ?? usual
      if (!(GOAL_PERIODS as readonly unknown[]).includes(period)) throw bad(`period must be one of ${GOAL_PERIODS.join(', ')}`)
      if (b.metric === 'days' && period === 'day') throw bad('A goal in days covers a week, a month or a year')
      let year: number | null = null
      if (b.metric === 'books' && period === 'year') {
        year = b.year === undefined ? new Date().getFullYear() : Number(b.year)
        if (!Number.isInteger(year) || year < 1900 || year > 3000) throw bad('year must be a four-digit year')
      }
      const where = { userId: me(req), metric: b.metric as string, year, period: period === usual ? null : (period as string) }
      const existing = await ReadingGoal.findOne({ where })
      const goal = existing ? await existing.update({ target }) : await ReadingGoal.create({ ...where, target })
      res.json({ id: goal.get('id'), metric: goal.get('metric'), period, year: goal.get('year'), target: goal.get('target') })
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
