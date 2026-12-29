import { Op } from 'sequelize'
import { habitsOf } from './habits.js'
import { Contributor, Edition, Holding, Read, ReadingGoal, ReadingSession, Work, WorkContributor, WorkUserState, type GoalPeriod } from '../model/index.js'

/** Checks an IANA time zone name, falling back to UTC. */
export function cleanZone(tz: unknown): string {
  if (typeof tz !== 'string' || !tz) return 'UTC'
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz })
    return tz
  } catch {
    return 'UTC'
  }
}

/** The calendar day (YYYY-MM-DD) a moment falls on in a time zone. */
export function dayKey(at: Date, tz: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at)
}

export const addDays = (key: string, n: number) => {
  const d = new Date(`${key}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

/**
 * Current and longest runs of consecutive days with any reading, given the active days. A rest day
 * without reading neither breaks a run nor counts towards it. Days run 0 to 6 from Sunday.
 */
export function streaks(activeDays: Set<string>, today: string, restDays: number[] = []) {
  const rests = (day: string) => restDays.includes(new Date(`${day}T12:00:00Z`).getUTCDay())
  const dayAfter = (day: string) => {
    let next = addDays(day, 1)
    for (let i = 0; i < 6 && !activeDays.has(next) && rests(next); i++) next = addDays(next, 1)
    return next
  }
  const sorted = [...activeDays].sort()
  let longest = 0
  let run = 0
  let prev: string | null = null
  for (const d of sorted) {
    run = prev && dayAfter(prev) === d ? run + 1 : 1
    longest = Math.max(longest, run)
    prev = d
  }
  // Today still counts as part of the streak until it ends without reading.
  let current = 0
  let day = activeDays.has(today) ? today : addDays(today, -1)
  for (let resting = 0; resting < 7; day = addDays(day, -1)) {
    if (activeDays.has(day)) {
      current++
      resting = 0
    } else if (rests(day)) resting++
    else break
  }
  return { current, longest }
}

interface SessionRow {
  holdingId: string
  kind: string
  startedAt: Date
  seconds: number
}

export async function sessionsBetween(userId: string, from: Date, to: Date): Promise<SessionRow[]> {
  const rows = await ReadingSession.findAll({
    attributes: ['holdingId', 'kind', 'startedAt', 'seconds'],
    where: { userId, startedAt: { [Op.gte]: from, [Op.lt]: to } },
    raw: true
  })
  return (rows as unknown as SessionRow[]).map((r) => ({ ...r, startedAt: new Date(r.startedAt) }))
}

/** Maps holdings to their works in one query. */
export async function worksOfHoldings(holdingIds: string[]) {
  if (!holdingIds.length) return new Map<string, { workId: string; format: string }>()
  const rows = await Holding.findAll({
    attributes: ['id'],
    where: { id: { [Op.in]: [...new Set(holdingIds)] } },
    include: [{ model: Edition, as: 'edition', attributes: ['workId', 'format'] }]
  })
  return new Map(rows.map((h) => [h.get('id') as string, { workId: (h.get('edition') as Edition).get('workId') as string, format: (h.get('edition') as Edition).get('format') as string }]))
}

export async function titles(workIds: string[]) {
  if (!workIds.length) return new Map<string, { title: string; authors: string[] }>()
  const works = await Work.findAll({
    attributes: ['id', 'title'],
    where: { id: { [Op.in]: workIds } },
    include: [{ model: WorkContributor, as: 'credits', include: [{ model: Contributor, as: 'contributor', attributes: ['id', 'name'] }] }]
  })
  return new Map(
    works.map((w) => [
      w.get('id') as string,
      {
        title: w.get('title') as string,
        authors: ((w.get('credits') as WorkContributor[]) ?? [])
          .filter((c) => ['author', 'writer'].includes(c.get('role') as string))
          .map((c) => (c.get('contributor') as Contributor).get('name') as string)
      }
    ])
  )
}

/** Time per day for the last `days` days, totals, streaks and the most-read books in that range. */
export async function readingStats(userId: string, opts: { days: number; tz: string; now?: Date }) {
  const now = opts.now ?? new Date()
  const today = dayKey(now, opts.tz)
  const firstDay = addDays(today, -(opts.days - 1))
  // A day of slack either side covers any time zone; days outside the range are dropped below.
  const sessions = await sessionsBetween(userId, new Date(`${addDays(firstDay, -1)}T00:00:00Z`), new Date(now.getTime() + 86_400_000))
  const byDay = new Map<string, { readSeconds: number; listenSeconds: number }>()
  const byHolding = new Map<string, number>()
  for (const s of sessions) {
    const key = dayKey(s.startedAt, opts.tz)
    if (key < firstDay || key > today) continue
    const d = byDay.get(key) ?? { readSeconds: 0, listenSeconds: 0 }
    if (s.kind === 'listen') d.listenSeconds += s.seconds
    else d.readSeconds += s.seconds
    byDay.set(key, d)
    byHolding.set(s.holdingId, (byHolding.get(s.holdingId) ?? 0) + s.seconds)
  }
  const days = []
  for (let k = firstDay; k <= today; k = addDays(k, 1)) days.push({ date: k, ...(byDay.get(k) ?? { readSeconds: 0, listenSeconds: 0 }) })

  // Streaks look at all history, not only the range shown.
  const allDays = await ReadingSession.findAll({ attributes: ['startedAt'], where: { userId, seconds: { [Op.gt]: 0 } }, raw: true })
  const active = new Set((allDays as unknown as { startedAt: Date }[]).map((r) => dayKey(new Date(r.startedAt), opts.tz)))

  const holdingWorks = await worksOfHoldings([...byHolding.keys()])
  const byWork = new Map<string, number>()
  for (const [h, sec] of byHolding) {
    const w = holdingWorks.get(h)?.workId
    if (w) byWork.set(w, (byWork.get(w) ?? 0) + sec)
  }
  const top = [...byWork.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)
  const names = await titles(top.map(([w]) => w))

  const finishedReads = await Read.findAll({ attributes: ['finishedAt'], where: { userId, outcome: 'finished' }, raw: true })
  const byYear = new Map<number, number>()
  for (const r of finishedReads as unknown as { finishedAt: Date | null }[]) {
    if (!r.finishedAt) continue
    const y = Number(dayKey(new Date(r.finishedAt), opts.tz).slice(0, 4))
    byYear.set(y, (byYear.get(y) ?? 0) + 1)
  }

  return {
    timeZone: opts.tz,
    from: firstDay,
    to: today,
    totals: {
      readSeconds: days.reduce((n, d) => n + d.readSeconds, 0),
      listenSeconds: days.reduce((n, d) => n + d.listenSeconds, 0),
      activeDays: days.filter((d) => d.readSeconds + d.listenSeconds > 0).length,
      finishedAllTime: finishedReads.length
    },
    streak: streaks(active, today, (await habitsOf(userId)).restDays),
    days,
    topBooks: top.map(([workId, seconds]) => ({ workId, seconds, ...(names.get(workId) ?? { title: '', authors: [] }) })),
    finishedByYear: [...byYear.entries()].sort((a, b) => a[0] - b[0]).map(([year, count]) => ({ year, count }))
  }
}

/** A year in review: books finished, time spent, busiest month, top authors and ratings. */
export async function yearInReview(userId: string, year: number, tz: string) {
  const from = new Date(Date.UTC(year, 0, 0))
  const to = new Date(Date.UTC(year + 1, 0, 2))
  const inYear = (d: Date) => dayKey(d, tz).startsWith(`${year}-`)

  const sessions = (await sessionsBetween(userId, from, to)).filter((s) => inYear(s.startedAt))
  const months = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, seconds: 0, finished: 0 }))
  const active = new Set<string>()
  let readSeconds = 0
  let listenSeconds = 0
  for (const s of sessions) {
    const key = dayKey(s.startedAt, tz)
    months[Number(key.slice(5, 7)) - 1].seconds += s.seconds
    if (s.seconds > 0) active.add(key)
    if (s.kind === 'listen') listenSeconds += s.seconds
    else readSeconds += s.seconds
  }

  const reads = (await Read.findAll({ where: { userId, outcome: 'finished', finishedAt: { [Op.gte]: from, [Op.lt]: to } }, order: [['finishedAt', 'ASC']] })).filter((r) =>
    inYear(r.get('finishedAt') as Date)
  )
  for (const r of reads) months[Number(dayKey(r.get('finishedAt') as Date, tz).slice(5, 7)) - 1].finished++
  const workIds = [...new Set(reads.map((r) => r.get('workId') as string))]
  const names = await titles(workIds)
  const states = workIds.length ? await WorkUserState.findAll({ where: { userId, workId: { [Op.in]: workIds } } }) : []
  const rating = new Map(states.map((s) => [s.get('workId') as string, s.get('rating') as number | null]))
  const favourite = new Set(states.filter((s) => s.get('favourite')).map((s) => s.get('workId') as string))

  const authorCount = new Map<string, number>()
  for (const id of workIds) for (const a of names.get(id)?.authors ?? []) authorCount.set(a, (authorCount.get(a) ?? 0) + 1)
  const rated = workIds.map((id) => rating.get(id)).filter((r): r is number => typeof r === 'number')
  const busiest = months.reduce((best, m) => (m.seconds > best.seconds ? m : best), months[0])

  return {
    year,
    timeZone: tz,
    finished: reads.map((r) => {
      const id = r.get('workId') as string
      return { workId: id, finishedAt: r.get('finishedAt'), rating: rating.get(id) ?? null, favourite: favourite.has(id), ...(names.get(id) ?? { title: '', authors: [] }) }
    }),
    totals: { books: reads.length, readSeconds, listenSeconds, activeDays: active.size },
    longestStreak: streaks(active, `${year}-12-31`, (await habitsOf(userId)).restDays).longest,
    busiestMonth: busiest.seconds > 0 ? busiest.month : null,
    months,
    topAuthors: [...authorCount.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5).map(([name, books]) => ({ name, books })),
    averageRating: rated.length ? Math.round((rated.reduce((a, b) => a + b, 0) / rated.length) * 100) / 100 : null
  }
}

/** The first day of the day, week (from Monday), month or year a day is in. */
export function periodStart(day: string, period: GoalPeriod): string {
  if (period === 'year') return `${day.slice(0, 4)}-01-01`
  if (period === 'month') return `${day.slice(0, 7)}-01`
  return period === 'week' ? addDays(day, -((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7)) : day
}

export const defaultPeriod = (metric: string): GoalPeriod => (metric === 'books' ? 'year' : 'day')

/** Pages turned in sittings: as logged, or worked out from how far they went through the book. */
async function pagesOf(rows: { holdingId: string; pages: number | null; fromFraction: number | null; toFraction: number | null }[]) {
  const ids = [...new Set(rows.filter((r) => r.pages === null).map((r) => r.holdingId))]
  const size = new Map<string, number>()
  for (let i = 0; i < ids.length; i += 500) {
    const found = await Holding.findAll({ attributes: ['id'], where: { id: { [Op.in]: ids.slice(i, i + 500) } }, include: [{ model: Edition, as: 'edition', attributes: ['pageCount'] }] })
    for (const h of found) size.set(h.get('id') as string, ((h.get('edition') as Edition).get('pageCount') as number | null) ?? 0)
  }
  return Math.round(rows.reduce((n, r) => n + (r.pages ?? Math.max(0, (r.toFraction ?? 0) - (r.fromFraction ?? r.toFraction ?? 0)) * (size.get(r.holdingId) ?? 0)), 0))
}

/** Goals with how far along each one is in its day, week, month or year. */
export async function goalsWithProgress(userId: string, tz: string, now = new Date()) {
  const goals = await ReadingGoal.findAll({ where: { userId }, order: [['metric', 'ASC'], ['year', 'DESC'], ['createdAt', 'ASC']] })
  const today = dayKey(now, tz)
  const out = []
  for (const g of goals) {
    const metric = g.get('metric') as string
    const period = (g.get('period') as GoalPeriod | null) ?? defaultPeriod(metric)
    const year = g.get('year') as number | null
    // A yearly book goal belongs to its own year, whichever one it is now.
    const first = metric === 'books' && year ? `${year}-01-01` : periodStart(today, period)
    const last = metric === 'books' && year ? `${year}-12-31` : today
    // A day of slack either side covers any time zone; days outside are dropped below.
    const range = { [Op.gte]: new Date(`${addDays(first, -1)}T00:00:00Z`), [Op.lt]: new Date(`${addDays(last, 2)}T00:00:00Z`) }
    const inside = (d: Date | string) => {
      const key = dayKey(new Date(d), tz)
      return key >= first && key <= last
    }
    let progress: number
    if (metric === 'books') {
      const reads = await Read.findAll({ attributes: ['finishedAt'], where: { userId, outcome: 'finished', finishedAt: range }, raw: true })
      progress = (reads as unknown as { finishedAt: Date }[]).filter((r) => inside(r.finishedAt)).length
    } else {
      const rows = (
        (await ReadingSession.findAll({ attributes: ['holdingId', 'startedAt', 'seconds', 'pages', 'fromFraction', 'toFraction'], where: { userId, startedAt: range }, raw: true })) as unknown as {
          holdingId: string
          startedAt: Date
          seconds: number
          pages: number | null
          fromFraction: number | null
          toFraction: number | null
        }[]
      ).filter((s) => inside(s.startedAt))
      if (metric === 'pages') progress = await pagesOf(rows)
      else if (metric === 'days') progress = new Set(rows.filter((s) => s.seconds > 0).map((s) => dayKey(new Date(s.startedAt), tz))).size
      else progress = Math.floor(rows.reduce((n, s) => n + s.seconds, 0) / 60)
    }
    out.push({ id: g.get('id'), metric, period, year, target: g.get('target'), progress })
  }
  return out
}
