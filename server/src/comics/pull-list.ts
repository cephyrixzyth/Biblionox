import { Op } from 'sequelize'
import { wantedJson } from '../acquisition/wanted.js'
import type { Access } from '../auth/access.js'
import { visibleChapters, visibleComicFollows, visibleWanted } from '../auth/listed.js'
import { ComicChapter, ComicFollow, WantedItem } from '../model/index.js'
import { chapterJson, radarOf } from './follow.js'

const DAY = 86_400_000

/** ISO week of a date, such as "2026-W50". Weeks start on Monday (UTC). */
export function isoWeek(d: Date): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
  const day = t.getUTCDay() || 7
  t.setUTCDate(t.getUTCDate() + 4 - day)
  const yearStart = Date.UTC(t.getUTCFullYear(), 0, 1)
  const week = Math.ceil(((t.getTime() - yearStart) / DAY + 1) / 7)
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

/** First and last moment of an ISO week. */
export function weekBounds(week: string): { start: Date; end: Date } {
  const m = /^(\d{4})-W(\d{2})$/.exec(week)
  if (!m) throw new Error('The week must look like 2026-W50')
  const year = Number(m[1])
  const n = Number(m[2])
  if (n < 1 || n > 53) throw new Error('The week must be between 1 and 53')
  const jan4 = new Date(Date.UTC(year, 0, 4))
  const monday = new Date(jan4.getTime() - ((jan4.getUTCDay() || 7) - 1) * DAY)
  const start = new Date(monday.getTime() + (n - 1) * 7 * DAY)
  return { start, end: new Date(start.getTime() + 7 * DAY) }
}

export const shiftWeek = (week: string, by: number) => isoWeek(new Date(weekBounds(week).start.getTime() + by * 7 * DAY + DAY))

/**
 * The week's pull list: chapters of followed series that came out (or were first seen) that
 * week, series whose next chapter is expected that week, and wanted comic issues whose release
 * date falls in it. Chapters found in a batch of more than three at once without a date (the
 * first look at a series, usually) are left out so they don't swamp the week. Only what the
 * person may see is listed.
 */
export async function pullList(access: Access, week: string, now = new Date()) {
  const { start, end } = weekBounds(week)
  const rows = await ComicChapter.findAll({
    where: { [Op.or]: [{ uploadedAt: { [Op.gte]: start, [Op.lt]: end } }, { uploadedAt: null, foundAt: { [Op.gte]: start, [Op.lt]: end } }] },
    limit: 2000
  })
  const batch = new Map<string, number>()
  for (const r of rows) if (!r.get('uploadedAt')) {
    const k = `${r.get('followId')}|${(r.get('foundAt') as Date).getTime()}`
    batch.set(k, (batch.get(k) ?? 0) + 1)
  }
  const kept = rows.filter((r) => r.get('uploadedAt') || (batch.get(`${r.get('followId')}|${(r.get('foundAt') as Date).getTime()}`) ?? 0) <= 3)
  const follows = new Map((await visibleComicFollows(access, await ComicFollow.findAll())).map((f) => [f.get('id') as string, f]))
  const chapters = (await visibleChapters(access, kept.filter((r) => follows.has(r.get('followId') as string))))
    .map((r) => {
      const f = follows.get(r.get('followId') as string)!
      const c = chapterJson(r)
      return { ...c, series: f.get('title') as string, coverUrl: (f.get('info') as { coverUrl?: string }).coverUrl ?? null, at: c.uploadedAt ?? c.foundAt }
    })
    .sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime() || a.series.localeCompare(b.series))

  const expected: { followId: string; series: string; expectedAt: string; state: string; usualWeekday: number | null; intervalDays: number | null }[] = []
  const arrived = new Set(chapters.map((c) => c.followId))
  for (const f of follows.values()) {
    if (arrived.has(f.get('id') as string)) continue
    const radar = await radarOf(f, now)
    if (!radar.expectedAt) continue
    const at = new Date(radar.expectedAt)
    if (at >= start && at < end) expected.push({ followId: f.get('id') as string, series: f.get('title') as string, expectedAt: radar.expectedAt, state: radar.state, usualWeekday: radar.usualWeekday, intervalDays: radar.intervalDays })
  }
  expected.sort((a, b) => a.expectedAt.localeCompare(b.expectedAt))

  const day = (d: Date) => d.toISOString().slice(0, 10)
  const wanted = await WantedItem.findAll({ where: { format: 'comic', releaseDate: { [Op.gte]: day(start), [Op.lt]: day(end) } }, order: [['releaseDate', 'ASC']] })
  const issues = await Promise.all((await visibleWanted(access, wanted)).map(wantedJson))
  return { week, start: start.toISOString(), end: end.toISOString(), previous: shiftWeek(week, -1), next: shiftWeek(week, 1), chapters, expected, issues }
}
