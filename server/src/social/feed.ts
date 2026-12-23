import { Op } from 'sequelize'
import { filterVisibleWorkIds, type Access } from '../auth/access.js'
import { Achievement, Read, WorkUserState } from '../model/index.js'
import { bookLines, sharers, type BookLine } from './people.js'

export type FeedKind = 'started' | 'finished' | 'rated' | 'reviewed' | 'achievements'

export interface FeedItem {
  kind: FeedKind
  at: Date
  userId: string
  username: string
  mine: boolean
  work?: BookLine
  rating?: number | null
  review?: string | null
  reviewSpoilers?: boolean
  /** For "achievements": the keys earned together. */
  achievements?: string[]
}

interface Raw extends Omit<FeedItem, 'username' | 'mine' | 'work'> {
  workId?: string
}

/**
 * What the people who share their reading have been doing, newest first: books started and
 * finished, ratings, reviews and achievements. It is read from the journal as it stands, so
 * there is nothing extra to keep in step, and a change of mind (a book made private, sharing
 * turned off) takes effect at once.
 *
 * Three rules decide what one person sees of another: the other shares their reading, they
 * haven't marked that book private, and the viewer may see the book at all.
 */
export async function feed(access: Access, options: { before?: Date; limit?: number } = {}): Promise<{ items: FeedItem[]; next: string | null }> {
  const limit = Math.min(Math.max(options.limit ?? 30, 1), 100)
  const people = await sharers()
  if (!people.size) return { items: [], next: null }
  const userId = { [Op.in]: [...people.keys()] }
  const before = options.before ?? new Date(Date.now() + 60_000)
  const lt = { [Op.lt]: before }

  const [started, finished, states, earned] = await Promise.all([
    Read.findAll({ where: { userId, startedAt: lt }, order: [['startedAt', 'DESC']], limit }),
    Read.findAll({ where: { userId, outcome: 'finished', finishedAt: lt }, order: [['finishedAt', 'DESC']], limit }),
    WorkUserState.findAll({ where: { userId, private: false, updatedAt: lt, [Op.or]: [{ rating: { [Op.ne]: null } }, { review: { [Op.ne]: null } }] }, order: [['updatedAt', 'DESC']], limit }),
    // One person can earn several at once, so read enough rows to fill a page of groups.
    Achievement.findAll({ where: { userId, earnedAt: lt }, order: [['earnedAt', 'DESC']], limit: limit * 4 })
  ])

  const raw: Raw[] = []
  for (const r of started) {
    const at = r.get('startedAt') as Date
    const end = r.get('finishedAt') as Date | null
    // A finish logged with no start has the same moment for both: one line, not two.
    if (end && end.getTime() === at.getTime()) continue
    raw.push({ kind: 'started', at, userId: r.get('userId') as string, workId: r.get('workId') as string })
  }
  for (const r of finished) raw.push({ kind: 'finished', at: r.get('finishedAt') as Date, userId: r.get('userId') as string, workId: r.get('workId') as string })
  for (const s of states) {
    const review = s.get('review') as string | null
    raw.push({
      kind: review ? 'reviewed' : 'rated',
      at: s.get('updatedAt') as Date,
      userId: s.get('userId') as string,
      workId: s.get('workId') as string,
      rating: s.get('rating') as number | null,
      review,
      reviewSpoilers: !!s.get('reviewSpoilers')
    })
  }
  const groups = new Map<string, Raw>()
  for (const a of earned) {
    const at = a.get('earnedAt') as Date
    const key = `${a.get('userId')}/${at.getTime()}`
    const g = groups.get(key) ?? { kind: 'achievements' as const, at, userId: a.get('userId') as string, achievements: [] }
    g.achievements!.push(a.get('key') as string)
    groups.set(key, g)
  }
  raw.push(...groups.values())

  raw.sort((a, b) => b.at.getTime() - a.at.getTime())
  // The page is cut before anything is hidden, so the next page starts where this one ended
  // whatever the viewer may see.
  const page = raw.slice(0, limit)
  const more = raw.length > limit || [started, finished, states].some((rows) => rows.length === limit) || earned.length === limit * 4
  const next = more && page.length ? page[page.length - 1].at.toISOString() : null

  const workIds = [...new Set(page.map((r) => r.workId).filter((id): id is string => !!id))]
  const visible = new Set(await filterVisibleWorkIds(access, workIds))
  const hidden = new Set(
    workIds.length ? (await WorkUserState.findAll({ attributes: ['userId', 'workId'], where: { userId, private: true, workId: { [Op.in]: workIds } } })).map((s) => `${s.get('userId')}/${s.get('workId')}`) : []
  )
  const books = await bookLines([...visible])

  const items: FeedItem[] = []
  for (const r of page) {
    const { workId, ...rest } = r
    if (workId && (!visible.has(workId) || hidden.has(`${r.userId}/${workId}`) || !books.has(workId))) continue
    items.push({ ...rest, username: people.get(r.userId)!, mine: r.userId === access.userId, ...(workId ? { work: books.get(workId) } : {}) })
  }
  return { items, next }
}
