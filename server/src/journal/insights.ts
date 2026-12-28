import { Op } from 'sequelize'
import { Edition, Holding, Read, ReadingSession, Work, WorkGenre } from '../model/index.js'
import { dayKey, sessionsBetween, titles } from './stats.js'

export interface Slice {
  name: string
  seconds: number
  finished: number
}

const shift = (day: string, n: number) => {
  const d = new Date(`${day}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
const span = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000) + 1

/** A real calendar day written as YYYY-MM-DD. */
export const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`)) && shift(v, 0) === v

/** The time just before: the month before a whole month, otherwise as many days again. */
function spanBefore(from: string, to: string) {
  const last = shift(from, -1)
  const wholeMonth = from.endsWith('-01') && shift(to, 1).endsWith('-01') && from.slice(0, 7) === to.slice(0, 7)
  return { from: wholeMonth ? `${last.slice(0, 7)}-01` : shift(from, -span(from, to)), to: last }
}

const inChunks = async <T>(ids: string[], find: (some: string[]) => Promise<T[]>) => {
  const out: T[] = []
  for (let i = 0; i < ids.length; i += 500) out.push(...(await find(ids.slice(i, i + 500))))
  return out
}

/** What is known about each book that time or a finish can be sorted by. */
async function facts(workIds: string[]) {
  const [works, editions, genres] = await Promise.all([
    inChunks(workIds, (id) => Work.findAll({ attributes: ['id', 'language'], where: { id }, raw: true }) as unknown as Promise<{ id: string; language: string | null }[]>),
    inChunks(workIds, (workId) => Edition.findAll({ attributes: ['workId', 'releaseDate', 'language'], where: { workId }, raw: true }) as unknown as Promise<{ workId: string; releaseDate: string | null; language: string | null }[]>),
    inChunks(workIds, (workId) => WorkGenre.findAll({ attributes: ['workId', 'name'], where: { workId }, order: [['name', 'ASC']], raw: true }) as unknown as Promise<{ workId: string; name: string }[]>)
  ])
  const names = new Map<string, { title: string; authors: string[] }>()
  for (let i = 0; i < workIds.length; i += 500) for (const [id, n] of await titles(workIds.slice(i, i + 500))) names.set(id, n)
  const out = new Map<string, { title: string; authors: string[]; genres: Set<string>; language: string | null; year: string | null }>()
  for (const w of works) out.set(w.id, { ...(names.get(w.id) ?? { title: '', authors: [] }), genres: new Set(), language: w.language, year: null })
  for (const e of editions) {
    const f = out.get(e.workId)
    if (!f) continue
    f.language ??= e.language
    // The first time it came out, not the copy on the shelf.
    const year = /^\d{4}/.exec(e.releaseDate ?? '')?.[0]
    if (year && (!f.year || year < f.year)) f.year = year
  }
  for (const g of genres) out.get(g.workId)?.genres.add(g.name)
  return out
}

/** Where reading time went between two days, when it happened, what was finished, and records of all time. */
export async function insights(userId: string, { from, to, tz }: { from: string; to: string; tz: string }) {
  const before = spanBefore(from, to)
  // A day of slack either side covers any time zone; days outside are dropped below.
  const rows = await sessionsBetween(userId, new Date(`${shift(before.from, -1)}T00:00:00Z`), new Date(`${shift(to, 2)}T00:00:00Z`))
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' })
  const sessions = rows.map((s) => ({ ...s, day: dayKey(s.startedAt, tz) }))
  const during = sessions.filter((s) => s.day >= from && s.day <= to)
  const earlier = sessions.filter((s) => s.day >= before.from && s.day <= before.to)

  const reads = ((await Read.findAll({ attributes: ['workId', 'finishedAt'], where: { userId, outcome: 'finished', finishedAt: { [Op.ne]: null } }, order: [['finishedAt', 'ASC']], raw: true })) as unknown as { workId: string; finishedAt: Date }[]).map((r) => ({
    workId: r.workId,
    day: dayKey(new Date(r.finishedAt), tz)
  }))
  const finished = reads.filter((r) => r.day >= from && r.day <= to)

  const holdings = await inChunks([...new Set(during.map((s) => s.holdingId))], (id) => Holding.findAll({ attributes: ['id'], where: { id }, include: [{ model: Edition, as: 'edition', attributes: ['workId', 'format'] }] }))
  const byHolding = new Map(holdings.map((h) => [h.get('id') as string, h.get('edition') as Edition]))
  const known = await facts([...new Set([...holdings.map((h) => (h.get('edition') as Edition).get('workId') as string), ...finished.map((r) => r.workId)])])

  const tables = { genre: new Map<string, Slice>(), author: new Map<string, Slice>(), language: new Map<string, Slice>(), decade: new Map<string, Slice>(), format: new Map<string, Slice>() }
  const add = (table: keyof typeof tables, names: Iterable<string>, seconds: number, done: number) => {
    for (const name of names) {
      const slice = tables[table].get(name) ?? { name, seconds: 0, finished: 0 }
      slice.seconds += seconds
      slice.finished += done
      tables[table].set(name, slice)
    }
  }
  const count = (workId: string, seconds: number, done: number) => {
    const f = known.get(workId)
    if (!f) return
    add('genre', f.genres, seconds, done)
    add('author', new Set(f.authors), seconds, done)
    if (f.language) add('language', [f.language.toLowerCase().split(/[-_]/)[0]], seconds, done)
    if (f.year) add('decade', [`${f.year.slice(0, 3)}0`], seconds, done)
  }
  const hours = new Array<number>(24).fill(0)
  const weekdays = new Array<number>(7).fill(0)
  for (const s of during) {
    hours[Number(clock.format(s.startedAt))] += s.seconds
    weekdays[(new Date(`${s.day}T12:00:00Z`).getUTCDay() + 6) % 7] += s.seconds
    const edition = byHolding.get(s.holdingId)
    if (!edition) continue
    count(edition.get('workId') as string, s.seconds, 0)
    add('format', [edition.get('format') as string], s.seconds, 0)
  }
  for (const r of finished) count(r.workId, 0, 1)
  const ranked = (t: Map<string, Slice>) => [...t.values()].sort((a, b) => b.seconds - a.seconds || b.finished - a.finished || a.name.localeCompare(b.name)).slice(0, 20)

  const totals = (list: typeof sessions, books: number) => ({
    seconds: list.reduce((n, s) => n + s.seconds, 0),
    activeDays: new Set(list.filter((s) => s.seconds > 0).map((s) => s.day)).size,
    finished: books
  })
  return {
    from,
    to,
    timeZone: tz,
    totals: totals(during, finished.length),
    before: totals(earlier, reads.filter((r) => r.day >= before.from && r.day <= before.to).length),
    groups: { genre: ranked(tables.genre), author: ranked(tables.author), language: ranked(tables.language), decade: ranked(tables.decade), format: ranked(tables.format) },
    hours,
    weekdays,
    finished: finished.map((r) => ({ workId: r.workId, title: known.get(r.workId)?.title ?? '', authors: known.get(r.workId)?.authors ?? [], date: r.day })),
    records: await records(userId, tz, reads)
  }
}

/** The best day, the longest sitting and the month with the most books, over everything. */
async function records(userId: string, tz: string, reads: { day: string }[]) {
  const all = (await ReadingSession.findAll({ attributes: ['startedAt', 'seconds'], where: { userId, seconds: { [Op.gt]: 0 } }, raw: true })) as unknown as { startedAt: Date; seconds: number }[]
  const days = new Map<string, number>()
  for (const s of all) {
    const day = dayKey(new Date(s.startedAt), tz)
    days.set(day, (days.get(day) ?? 0) + s.seconds)
  }
  const months = new Map<string, number>()
  for (const r of reads) months.set(r.day.slice(0, 7), (months.get(r.day.slice(0, 7)) ?? 0) + 1)
  // The first to reach a record keeps it.
  const best = (m: Map<string, number>) => [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]
  const day = best(days)
  const month = best(months)

  const long = await ReadingSession.findOne({ where: { userId, seconds: { [Op.gt]: 0 } }, order: [['seconds', 'DESC'], ['startedAt', 'ASC']] })
  const edition = long && ((await Holding.findByPk(long.get('holdingId') as string, { include: [{ model: Edition, as: 'edition' }] }))?.get('edition') as Edition | undefined)
  const workId = (edition?.get('workId') as string | undefined) ?? null
  return {
    bestDay: day ? { date: day[0], seconds: day[1] } : null,
    longestSitting: long ? { seconds: long.get('seconds') as number, date: dayKey(long.get('startedAt') as Date, tz), workId, title: workId ? ((await titles([workId])).get(workId)?.title ?? '') : '' } : null,
    bestMonth: month ? { month: month[0], finished: month[1] } : null
  }
}
