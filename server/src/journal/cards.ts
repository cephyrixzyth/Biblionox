import { Op } from 'sequelize'
import type { Access } from '../auth/access.js'
import { seriesGaps } from '../library/series-gaps.js'
import { workWhere } from '../library/work-filters.js'
import { Read, ReadingGoal, ReadingSession, Series, Work, WorkSeries } from '../model/index.js'
import { addDays, dayKey, sessionsBetween, worksOfHoldings } from './stats.js'

/** What the Home cards about your own reading are drawn from: the year's goal, the week, and holes in your series. */

/** At most this many covers on the goal's wall. */
const WALL = 60
/** Before this many days of the year have passed, a pace says more about one weekend than the year. */
const PACE_FROM_DAY = 14
const SERIES_SHOWN = 4
/** At most this many places are drawn for one series, starting just before its first hole. */
const PLACES = 14

const dayOfYear = (key: string) => Math.round((Date.parse(`${key}T00:00:00Z`) - Date.parse(`${key.slice(0, 4)}-01-01T00:00:00Z`)) / 86_400_000) + 1

/** This year's book goal with the books finished so far, newest first, and where this pace ends. */
export async function goalCard(userId: string, tz: string, now = new Date()) {
  const today = dayKey(now, tz)
  const year = Number(today.slice(0, 4))
  const goal = await ReadingGoal.findOne({ where: { userId, metric: 'books', year } })
  if (!goal) return null
  const reads = await Read.findAll({
    attributes: ['workId', 'finishedAt'],
    where: { userId, outcome: 'finished', finishedAt: { [Op.gte]: new Date(Date.UTC(year, 0, 0)), [Op.lt]: new Date(Date.UTC(year + 1, 0, 2)) } },
    order: [['finishedAt', 'DESC']]
  })
  const finished = reads.filter((r) => dayKey(new Date(r.get('finishedAt') as Date), tz).startsWith(`${year}-`))
  const passed = dayOfYear(today)
  return {
    year,
    target: goal.get('target') as number,
    progress: finished.length,
    /** Books by the end of the year at this pace; null while it is too early to say. */
    pace: finished.length && passed >= PACE_FROM_DAY ? Math.round((finished.length / passed) * dayOfYear(`${year}-12-31`)) : null,
    workIds: finished.slice(0, WALL).map((r) => r.get('workId') as string)
  }
}

/** The last seven days: time and books on each, and the time in the seven before them. */
export async function weekCard(userId: string, tz: string, now = new Date()) {
  const today = dayKey(now, tz)
  const first = addDays(today, -6)
  const before = addDays(first, -7)
  // A day of slack either side covers any time zone.
  const sessions = await sessionsBetween(userId, new Date(`${addDays(before, -1)}T00:00:00Z`), new Date(now.getTime() + 86_400_000))
  const works = await worksOfHoldings(sessions.map((s) => s.holdingId))
  const days = Array.from({ length: 7 }, (_, i) => ({ date: addDays(first, i), seconds: 0, books: new Map<string, number>() }))
  let lastWeek = 0
  for (const s of sessions) {
    const key = dayKey(s.startedAt, tz)
    if (key >= before && key < first) lastWeek += s.seconds
    const day = days.find((d) => d.date === key)
    if (!day) continue
    day.seconds += s.seconds
    const workId = works.get(s.holdingId)?.workId
    if (workId && s.seconds > 0) day.books.set(workId, (day.books.get(workId) ?? 0) + s.seconds)
  }
  return {
    seconds: days.reduce((n, d) => n + d.seconds, 0),
    lastWeek,
    days: days.map((d) => ({ date: d.date, seconds: d.seconds, workIds: [...d.books].sort((a, b) => b[1] - a[1]).map(([id]) => id) }))
  }
}

/** Whether there is anything to say about the week. */
export async function readLately(userId: string) {
  return (await ReadingSession.count({ where: { userId, seconds: { [Op.gt]: 0 }, startedAt: { [Op.gte]: new Date(Date.now() - 8 * 86_400_000) } } })) > 0
}

export interface GapSeries {
  id: string
  name: string
  gaps: number[]
  /** Books and missing numbers in order, around the first hole. */
  places: ({ workId: string } | { missing: number })[]
}

/** Series someone has read from lately that have numbers missing, last read first. */
export async function seriesWithGaps(userId: string, access: Access): Promise<GapSeries[]> {
  const reads = await Read.findAll({ attributes: ['workId'], where: { userId }, order: [['updatedAt', 'DESC']], limit: 300 })
  const recent = [...new Set(reads.map((r) => r.get('workId') as string))]
  if (!recent.length) return []
  const mine = await WorkSeries.findAll({
    attributes: ['seriesId', 'workId'],
    where: { workId: { [Op.in]: recent } },
    include: [{ model: Series, as: 'series', attributes: ['id', 'name'], where: { kind: 'series' } }]
  })
  const rank = new Map(recent.map((id, i) => [id, i]))
  mine.sort((a, b) => rank.get(a.get('workId') as string)! - rank.get(b.get('workId') as string)!)
  const names = new Map(mine.map((l) => [l.get('seriesId') as string, (l.get('series') as Series).get('name') as string]))
  if (!names.size) return []
  const links = await WorkSeries.findAll({ attributes: ['seriesId', 'workId', 'position'], where: { seriesId: { [Op.in]: [...names.keys()] } } })

  const out: GapSeries[] = []
  for (const [id, name] of names) {
    if (out.length === SERIES_SHOWN) break
    const all = links.filter((l) => l.get('seriesId') === id)
    // Every book counts as there, so one someone may not see is never called missing.
    const holes = seriesGaps(all.map((l) => l.get('position') as string | null))
    if (!holes.length) continue
    const visible = new Set((await Work.findAll({ attributes: ['id'], where: workWhere({ seriesId: id }, userId, access) })).map((w) => w.get('id') as string))
    const books = all
      .map((l) => ({ workId: l.get('workId') as string, at: Number.parseFloat((l.get('position') as string | null) ?? '') }))
      .filter((b) => visible.has(b.workId) && Number.isFinite(b.at))
    const highest = Math.max(0, ...books.map((b) => b.at))
    const gaps = holes.filter((n) => n < highest)
    if (!gaps.length) continue
    const places = [...books.map((b) => ({ at: b.at, place: { workId: b.workId } })), ...gaps.map((n) => ({ at: n, place: { missing: n } }))].sort((a, b) => a.at - b.at)
    const start = Math.max(0, places.findIndex((p) => 'missing' in p.place) - 1)
    out.push({ id, name, gaps, places: places.slice(start, start + PLACES).map((p) => p.place) })
  }
  return out
}
