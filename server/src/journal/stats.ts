import { Op } from 'sequelize'
import { Contributor, Edition, Holding, Read, ReadingGoal, ReadingSession, Work, WorkContributor, WorkUserState } from '../model/index.js'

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

/** Current and longest runs of consecutive days with any reading, given the active days. */
export function streaks(activeDays: Set<string>, today: string) {
  const sorted = [...activeDays].sort()
  let longest = 0
  let run = 0
  let prev: string | null = null
  for (const d of sorted) {
    run = prev && addDays(prev, 1) === d ? run + 1 : 1
    longest = Math.max(longest, run)
    prev = d
  }
  // Today still counts as part of the streak until it ends without reading.
  let current = 0
  let day = activeDays.has(today) ? today : addDays(today, -1)
  while (activeDays.has(day)) {
    current++
    day = addDays(day, -1)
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
    streak: streaks(active, today),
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
    longestStreak: streaks(active, `${year}-12-31`).longest,
    busiestMonth: busiest.seconds > 0 ? busiest.month : null,
    months,
    topAuthors: [...authorCount.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5).map(([name, books]) => ({ name, books })),
    averageRating: rated.length ? Math.round((rated.reduce((a, b) => a + b, 0) / rated.length) * 100) / 100 : null
  }
}

/** Goals with how far along each one is: books this year, minutes today. */
export async function goalsWithProgress(userId: string, tz: string, now = new Date()) {
  const goals = await ReadingGoal.findAll({ where: { userId }, order: [['metric', 'ASC'], ['year', 'DESC']] })
  const today = dayKey(now, tz)
  const out = []
  for (const g of goals) {
    let progress: number
    if (g.get('metric') === 'books') {
      const year = g.get('year') as number
      const reads = await Read.findAll({
        attributes: ['finishedAt'],
        where: { userId, outcome: 'finished', finishedAt: { [Op.gte]: new Date(Date.UTC(year, 0, 0)), [Op.lt]: new Date(Date.UTC(year + 1, 0, 2)) } },
        raw: true
      })
      progress = (reads as unknown as { finishedAt: Date }[]).filter((r) => dayKey(new Date(r.finishedAt), tz).startsWith(`${year}-`)).length
    } else {
      const sessions = await sessionsBetween(userId, new Date(now.getTime() - 2 * 86_400_000), new Date(now.getTime() + 86_400_000))
      progress = Math.floor(sessions.filter((s) => dayKey(s.startedAt, tz) === today).reduce((n, s) => n + s.seconds, 0) / 60)
    }
    out.push({ id: g.get('id'), metric: g.get('metric'), year: g.get('year'), target: g.get('target'), progress })
  }
  return out
}
