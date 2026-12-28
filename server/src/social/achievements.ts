import { Op } from 'sequelize'
import { habitsOf } from '../journal/habits.js'
import { cleanZone, goalsWithProgress, streaks } from '../journal/stats.js'
import { Achievement, Edition, Holding, ProgressEvent, Read, ReadingGroupMember, ReadingSession, Recommendation, SocialProfile, User, WorkUserState } from '../model/index.js'

/**
 * Achievements, earned from the reading journal: books finished, hours spent, streaks and a few
 * habits. Each has a number to reach; the apps name and describe them. Once earned an
 * achievement is kept, even if the streak ends or the history is tidied.
 */
export type Metric = 'books' | 'hours' | 'streak' | 'audiobooks' | 'comics' | 'formats' | 'reviews' | 'ratings' | 'sitting' | 'night' | 'early' | 'goals' | 'recommendations' | 'together' | 'rereads'

export interface AchievementDef {
  key: string
  metric: Metric
  target: number
}

const tiers = (metric: Metric, targets: number[]): AchievementDef[] => targets.map((target) => ({ key: `${metric}-${target}`, metric, target }))

export const ACHIEVEMENTS: AchievementDef[] = [
  ...tiers('books', [1, 5, 10, 25, 50, 100, 250, 500]),
  ...tiers('hours', [1, 10, 50, 100, 500, 1000]),
  ...tiers('streak', [3, 7, 30, 100, 365]),
  ...tiers('reviews', [1, 10, 50]),
  ...tiers('ratings', [10, 100]),
  { key: 'listener', metric: 'audiobooks', target: 1 },
  { key: 'panels', metric: 'comics', target: 1 },
  { key: 'all-rounder', metric: 'formats', target: 3 },
  // One sitting of three hours or more.
  { key: 'marathon', metric: 'sitting', target: 3 },
  { key: 'night-owl', metric: 'night', target: 1 },
  { key: 'early-bird', metric: 'early', target: 1 },
  { key: 'goal', metric: 'goals', target: 1 },
  { key: 'reread', metric: 'rereads', target: 1 },
  { key: 'recommender', metric: 'recommendations', target: 1 },
  { key: 'together', metric: 'together', target: 1 }
]

/** Where a person stands on every measure. */
export async function tally(userId: string, tz: string, now = new Date()): Promise<Record<Metric, number>> {
  const reads = (await Read.findAll({ attributes: ['workId'], where: { userId, outcome: 'finished' }, raw: true })) as unknown as { workId: string }[]
  const times = new Map<string, number>()
  for (const r of reads) times.set(r.workId, (times.get(r.workId) ?? 0) + 1)
  const finished = [...times.keys()]

  const owned = new Map<string, Set<string>>()
  for (let i = 0; i < finished.length; i += 500) {
    const editions = (await Edition.findAll({ attributes: ['workId', 'format'], where: { workId: { [Op.in]: finished.slice(i, i + 500) } }, raw: true })) as unknown as { workId: string; format: string }[]
    for (const e of editions) owned.set(e.workId, (owned.get(e.workId) ?? new Set()).add(e.format))
  }
  // A book here in several formats counts as the one it was finished in: reading the ebook to the
  // end isn't finishing the audiobook. A finish written into the journal by hand doesn't say which.
  const finishedIn = new Map<string, Set<string>>()
  if ([...owned.values()].some((f) => f.size > 1)) {
    const ends = await ProgressEvent.findAll({
      attributes: ['holdingId'],
      where: { userId, finished: true },
      include: [{ model: Holding, as: 'holding', attributes: ['id'], required: true, include: [{ model: Edition, as: 'edition', attributes: ['workId', 'format'], required: true }] }]
    })
    for (const e of ends) {
      const edition = (e.get('holding') as Holding).get('edition') as Edition
      const workId = edition.get('workId') as string
      finishedIn.set(workId, (finishedIn.get(workId) ?? new Set()).add(edition.get('format') as string))
    }
  }
  const formats = new Map<string, Set<string>>()
  for (const [workId, all] of owned) for (const f of finishedIn.get(workId) ?? all) formats.set(f, (formats.get(f) ?? new Set()).add(workId))

  const sessions = (await ReadingSession.findAll({ attributes: ['startedAt', 'seconds'], where: { userId, seconds: { [Op.gt]: 0 } }, raw: true })) as unknown as { startedAt: Date; seconds: number }[]
  // One formatter for all rows: making one per row is what takes the time.
  const local = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
  const days = new Set<string>()
  let seconds = 0
  let longest = 0
  let night = 0
  let early = 0
  const parts = (at: Date) => {
    const p = Object.fromEntries(local.formatToParts(at).map((x) => [x.type, x.value]))
    return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) }
  }
  const today = parts(now).day
  for (const s of sessions) {
    const { day, hour } = parts(new Date(s.startedAt))
    days.add(day)
    seconds += s.seconds
    longest = Math.max(longest, s.seconds)
    // Ten minutes at least, so a place synced in the small hours doesn't count.
    if (s.seconds >= 600) {
      if (hour < 4) night++
      else if (hour < 6) early++
    }
  }

  const [reviews, ratings, goals, recommendations, together] = await Promise.all([
    WorkUserState.count({ where: { userId, review: { [Op.ne]: null } } }),
    WorkUserState.count({ where: { userId, rating: { [Op.ne]: null } } }),
    goalsWithProgress(userId, tz, now),
    Recommendation.count({ where: { fromUserId: userId } }),
    ReadingGroupMember.count({ where: { userId, joinedAt: { [Op.ne]: null } } })
  ])

  return {
    books: finished.length,
    hours: Math.floor(seconds / 3600),
    streak: streaks(days, today, (await habitsOf(userId)).restDays).longest,
    audiobooks: formats.get('audiobook')?.size ?? 0,
    comics: formats.get('comic')?.size ?? 0,
    formats: ['ebook', 'audiobook', 'comic'].filter((f) => formats.get(f)?.size).length,
    reviews,
    ratings,
    sitting: Math.floor(longest / 3600),
    night,
    early,
    goals: goals.filter((g) => g.metric === 'books' && g.progress >= (g.target as number)).length,
    recommendations,
    together,
    rereads: [...times.values()].filter((n) => n > 1).length
  }
}

/**
 * Works out what a person has earned and records anything new. Everything found in one go gets
 * the same moment, so the feed can show it as one line.
 */
export async function evaluate(userId: string, tz: string, now = new Date()) {
  const progress = await tally(userId, tz, now)
  const rows = await Achievement.findAll({ where: { userId } })
  const earned = new Map(rows.map((r) => [r.get('key') as string, r.get('earnedAt') as Date]))
  const fresh = ACHIEVEMENTS.filter((a) => !earned.has(a.key) && progress[a.metric] >= a.target)
  for (const a of fresh) {
    try {
      await Achievement.create({ userId, key: a.key, earnedAt: now })
      earned.set(a.key, now)
    } catch {
      // Earned a moment ago by another request.
      const row = await Achievement.findOne({ where: { userId, key: a.key } })
      if (row) earned.set(a.key, row.get('earnedAt') as Date)
    }
  }
  return {
    achievements: ACHIEVEMENTS.map((a) => ({ key: a.key, metric: a.metric, target: a.target, progress: Math.min(progress[a.metric], a.target), earnedAt: earned.get(a.key) ?? null })),
    fresh: fresh.map((a) => a.key)
  }
}

/** Daily: checks everyone who read in the last two days, so the feed hears of achievements nobody went looking for. */
export async function evaluateRecentReaders(now = new Date()): Promise<number> {
  const recent = (await ReadingSession.findAll({ attributes: ['userId'], where: { endedAt: { [Op.gte]: new Date(now.getTime() - 2 * 86_400_000) } }, group: ['userId'], raw: true })) as unknown as { userId: string }[]
  let checked = 0
  for (const { userId } of recent) {
    const user = await User.findByPk(userId, { attributes: ['id', 'disabled'] })
    if (!user || user.get('disabled')) continue
    const zone = (await SocialProfile.findByPk(userId))?.get('timeZone') as string | null
    await evaluate(userId, cleanZone(zone), now)
    checked++
  }
  return checked
}
