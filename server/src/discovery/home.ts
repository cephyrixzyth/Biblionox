import { Op, type WhereOptions } from 'sequelize'
import type { Access } from '../auth/access.js'
import { continueWorkIds } from '../api/library.js'
import { readLately, seriesWithGaps } from '../journal/cards.js'
import { hasHighlights } from '../library/daily-highlight.js'
import { shelfQuery } from '../api/shelves.js'
import { similarTo } from '../library/similar.js'
import { workOrder, workWhere, type WorkRules } from '../library/work-filters.js'
import { Edition, Holding, Read, ReadingGoal, ReadingShelf, Series, Work, WorkContributor, WorkSeries, WorkUserState } from '../model/index.js'
import { UUID } from '../ids.js'

/** Rows built from the library itself. */
export const LIBRARY_ROWS = [
  'continue',
  'up-next',
  'time-to-read',
  'week',
  'goal',
  'highlight',
  'recent',
  'want',
  'more-by-authors',
  'because',
  'series-gaps',
  'rediscover',
  'quick-listens',
  'favourites',
  'finished'
] as const
/** Rows from outside the library, filled by discovery plugins. */
export const DISCOVERY_ROWS = ['deals-digital', 'free', 'popular', 'deals-print'] as const
export type HomeRowId = (typeof LIBRARY_ROWS)[number] | (typeof DISCOVERY_ROWS)[number] | 'libraries' | `shelf:${string}`

/** The order a new person sees. Personal shelves are added, hidden, after these. */
export const DEFAULT_ORDER: HomeRowId[] = [
  'continue',
  'up-next',
  'time-to-read',
  'week',
  'goal',
  'highlight',
  'recent',
  'deals-digital',
  'free',
  'want',
  'more-by-authors',
  'because',
  'series-gaps',
  'popular',
  'deals-print',
  'rediscover',
  'quick-listens',
  'favourites',
  'finished',
  'libraries'
]

export interface HomeLayout {
  order: string[]
  hidden: string[]
}

const known = (id: string, shelfIds: Set<string>) => (DEFAULT_ORDER as string[]).includes(id) || (id.startsWith('shelf:') && shelfIds.has(id.slice(6)))

/** A saved layout, cleaned up and with rows added since it was saved put in their default place. */
export function mergeLayout(saved: unknown, shelfIds: string[]): HomeLayout {
  const ids = new Set(shelfIds)
  const raw = (saved && typeof saved === 'object' ? saved : {}) as Partial<HomeLayout>
  const order = [...new Set((Array.isArray(raw.order) ? raw.order : []).filter((x): x is string => typeof x === 'string' && known(x, ids)))]
  const hidden = new Set((Array.isArray(raw.hidden) ? raw.hidden : []).filter((x): x is string => typeof x === 'string' && known(x, ids)))
  for (const [n, id] of DEFAULT_ORDER.entries()) {
    if (order.includes(id)) continue
    // Put it after the row it follows by default, so a new row lands somewhere sensible.
    const before = DEFAULT_ORDER.slice(0, n).reverse().find((x) => order.includes(x))
    order.splice(before ? order.indexOf(before) + 1 : 0, 0, id)
  }
  for (const s of shelfIds) {
    const id = `shelf:${s}`
    if (!order.includes(id)) {
      order.push(id)
      // Shelves start hidden; people choose which to show.
      if (!Array.isArray(raw.order) || !raw.order.includes(id)) hidden.add(id)
    }
  }
  return { order, hidden: order.filter((id) => hidden.has(id)) }
}

/** Checks a layout sent by an app. Throws a readable message. */
export function cleanLayout(input: unknown, shelfIds: string[]): HomeLayout {
  if (!input || typeof input !== 'object') throw new Error('layout must be an object')
  const raw = input as Record<string, unknown>
  if (!Array.isArray(raw.order) || !Array.isArray(raw.hidden)) throw new Error('layout needs order and hidden lists')
  if (raw.order.length > 500 || raw.hidden.length > 500) throw new Error('layout is too long')
  return mergeLayout({ order: raw.order, hidden: raw.hidden }, shelfIds)
}

/** A day number, so "random" rows stay the same all day and change the next. */
const today = () => Math.floor(Date.now() / 86_400_000)

/** Same list, shuffled the same way for the same seed. */
export function seededShuffle<T>(list: T[], seed: number): T[] {
  const out = list.slice()
  let s = seed >>> 0 || 1
  const next = () => {
    s ^= s << 13
    s >>>= 0
    s ^= s >>> 17
    s ^= s << 5
    s >>>= 0
    return s / 0x100000000
  }
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

export interface HomeRow {
  id: string
  /** Extra words for the row's title, such as the book in "Because you read …" or a shelf's name. */
  about?: string
  /** For "see all": filters for the library page, or a shelf id. */
  link?: { rules?: WorkRules; shelfId?: string; seriesId?: string; authorId?: string }
  workIds: string[]
}

const LIMIT = 18

/** Builds one home row of works for a person. Returns null when the row has nothing to show. */
export class HomeRows {
  private finishedCache: string[] | null = null
  private startedCache: Set<string> | null = null

  constructor(
    private readonly userId: string,
    private readonly access: Access
  ) {}

  private where(rules: WorkRules, ids?: string[]): WhereOptions {
    const parts: WhereOptions[] = [workWhere(rules, this.userId, this.access)]
    if (ids) parts.push({ id: { [Op.in]: ids.length ? ids : ['00000000-0000-0000-0000-000000000000'] } })
    return { [Op.and]: parts }
  }

  private async ids(rules: WorkRules, opts: { ids?: string[]; limit?: number; order?: ReturnType<typeof workOrder> } = {}) {
    const rows = await Work.findAll({ attributes: ['id'], where: this.where(rules, opts.ids), order: opts.order ?? workOrder(rules.sort, this.userId), limit: opts.limit ?? LIMIT })
    return rows.map((w) => w.get('id') as string)
  }

  /** Works finished, most recently first: from the journal, then from progress. */
  private async finished(): Promise<string[]> {
    if (this.finishedCache) return this.finishedCache
    const reads = await Read.findAll({ attributes: ['workId', 'finishedAt'], where: { userId: this.userId, outcome: 'finished' }, order: [['finishedAt', 'DESC']], limit: 500 })
    const out = [...new Set(reads.map((r) => r.get('workId') as string))]
    const more = await this.ids({ status: 'finished' }, { limit: 500 })
    for (const id of more) if (!out.includes(id)) out.push(id)
    this.finishedCache = out
    return out
  }

  /** Works with any progress or a status, read or not: anything that isn't "unread". */
  private async started(ids: string[]): Promise<Set<string>> {
    if (!ids.length) return new Set()
    const unread = new Set(await this.ids({ status: 'unread' }, { ids, limit: ids.length, order: [['id', 'ASC']] }))
    return new Set(ids.filter((id) => !unread.has(id)))
  }

  async row(id: string): Promise<HomeRow | null> {
    let r: HomeRow | null = null
    switch (id) {
      case 'continue':
        r = { id, workIds: await continueWorkIds(this.userId, this.access, LIMIT) }
        break
      // The web app draws this one as a chooser of its own; the books are the ones it chooses from.
      case 'time-to-read':
        r = { id, workIds: await continueWorkIds(this.userId, this.access, LIMIT) }
        break
      // One highlight rather than a row of books; the web app asks for it with its own time zone.
      case 'highlight':
        return (await hasHighlights(this.userId)) ? { id, workIds: [] } : null
      // Cards of their own too, asked for with the person's time zone.
      case 'week':
        return (await readLately(this.userId)) ? { id, workIds: [] } : null
      case 'goal':
        return (await ReadingGoal.count({ where: { userId: this.userId, metric: 'books', year: { [Op.gte]: new Date().getUTCFullYear() - 1 } } })) ? { id, workIds: [] } : null
      case 'series-gaps':
        return (await seriesWithGaps(this.userId, this.access)).length ? { id, workIds: [] } : null
      case 'recent':
        r = { id, link: { rules: { sort: 'added' } }, workIds: await this.ids({ sort: 'added' }) }
        break
      case 'want':
        r = { id, link: { rules: { status: 'want' } }, workIds: await this.ids({ status: 'want', sort: 'added' }) }
        break
      case 'favourites':
        r = { id, link: { rules: { favourite: true } }, workIds: await this.ids({ favourite: true, sort: 'rating' }) }
        break
      case 'finished':
        r = { id, link: { rules: { status: 'finished' } }, workIds: (await this.finished()).slice(0, LIMIT) }
        break
      case 'rediscover': {
        const pool = await this.ids({ status: 'unread' }, { limit: 3000, order: [['id', 'ASC']] })
        r = { id, link: { rules: { status: 'unread' } }, workIds: seededShuffle(pool, today()).slice(0, LIMIT) }
        break
      }
      case 'up-next':
        r = { id, workIds: await this.upNext() }
        break
      case 'more-by-authors':
        r = { id, workIds: await this.moreByAuthors() }
        break
      case 'because':
        r = await this.because()
        break
      case 'quick-listens':
        r = { id, workIds: await this.quickListens() }
        break
      default:
        if (id.startsWith('shelf:') && UUID.test(id.slice(6))) r = await this.shelf(id.slice(6))
    }
    if (!r) return null
    // Whatever the row, only books this person may see.
    return r.workIds.length ? r : null
  }

  /** The next book in each series the person has finished a book of, and hasn't started yet. */
  private async upNext(): Promise<string[]> {
    const finished = await this.finished()
    if (!finished.length) return []
    const links = await WorkSeries.findAll({
      attributes: ['seriesId', 'workId', 'position'],
      where: { workId: { [Op.in]: finished.slice(0, 300) } },
      include: [{ model: Series, as: 'series', attributes: ['id', 'kind'], where: { kind: 'series' } }]
    })
    const seriesIds = [...new Set(links.map((l) => l.get('seriesId') as string))]
    if (!seriesIds.length) return []
    const all = await WorkSeries.findAll({ attributes: ['seriesId', 'workId', 'position'], where: { seriesId: { [Op.in]: seriesIds } } })
    const num = (p: unknown) => {
      const n = parseFloat(String(p ?? ''))
      return Number.isFinite(n) ? n : null
    }
    const started = await this.started([...new Set(all.map((l) => l.get('workId') as string))])
    const rank = new Map(finished.map((w, i) => [w, i]))
    const picks: { workId: string; rank: number }[] = []
    for (const sid of seriesIds) {
      const inSeries = all.filter((l) => l.get('seriesId') === sid)
      // Someone already on a book of this series sees it under Continue instead.
      if (inSeries.some((l) => started.has(l.get('workId') as string) && !rank.has(l.get('workId') as string))) continue
      const done = inSeries.filter((l) => rank.has(l.get('workId') as string))
      const reached = Math.max(...done.map((l) => num(l.get('position')) ?? -Infinity))
      const next = inSeries
        .filter((l) => !started.has(l.get('workId') as string) && num(l.get('position')) !== null && num(l.get('position'))! > reached)
        .sort((a, b) => num(a.get('position'))! - num(b.get('position'))!)[0]
      if (next) picks.push({ workId: next.get('workId') as string, rank: Math.min(...done.map((l) => rank.get(l.get('workId') as string)!)) })
    }
    const ordered = picks.sort((a, b) => a.rank - b.rank).map((p) => p.workId)
    return this.ids({}, { ids: ordered, limit: LIMIT }).then((visible) => ordered.filter((id) => visible.includes(id)).slice(0, LIMIT))
  }

  /** Unread books by the authors of books the person finished, rated highly or marked favourite. */
  private async moreByAuthors(): Promise<string[]> {
    const liked = new Set((await this.finished()).slice(0, 200))
    for (const s of await WorkUserState.findAll({ attributes: ['workId'], where: { userId: this.userId, [Op.or]: [{ favourite: true }, { rating: { [Op.gte]: 4 } }] }, limit: 500 })) {
      liked.add(s.get('workId') as string)
    }
    if (!liked.size) return []
    const credits = await WorkContributor.findAll({ attributes: ['contributorId'], where: { workId: { [Op.in]: [...liked] }, role: { [Op.in]: ['author', 'writer'] } } })
    const counts = new Map<string, number>()
    for (const c of credits) counts.set(c.get('contributorId') as string, (counts.get(c.get('contributorId') as string) ?? 0) + 1)
    const authors = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([id]) => id)
    if (!authors.length) return []
    const theirs = await WorkContributor.findAll({ attributes: ['workId', 'contributorId'], where: { contributorId: { [Op.in]: authors }, role: { [Op.in]: ['author', 'writer'] } } })
    const candidates = [...new Set(theirs.map((t) => t.get('workId') as string))].filter((w) => !liked.has(w))
    const unread = await this.ids({ status: 'unread' }, { ids: candidates.slice(0, 2000), limit: 200, order: [['id', 'ASC']] })
    // Favourite authors first, then a daily mix within each.
    const authorOf = new Map(theirs.map((t) => [t.get('workId') as string, t.get('contributorId') as string]))
    return seededShuffle(unread, today())
      .sort((a, b) => (counts.get(authorOf.get(b)!) ?? 0) - (counts.get(authorOf.get(a)!) ?? 0))
      .slice(0, LIMIT)
  }

  /** Unread books most like the last book finished. Books by its author have a row of their own. */
  private async because(): Promise<HomeRow | null> {
    for (const last of (await this.finished()).slice(0, 5)) {
      const alike = (await similarTo(last)).filter((s) => s.tags.length)
      const score = new Map(alike.slice(0, 2000).map((s) => [s.workId, s.score]))
      if (!score.size) continue
      const unread = await this.ids({ status: 'unread' }, { ids: [...score.keys()], limit: score.size, order: [['id', 'ASC']] })
      const ordered = seededShuffle(unread, today()).sort((a, b) => score.get(b)! - score.get(a)!)
      if (!ordered.length) continue
      const work = await Work.findByPk(last, { attributes: ['title'] })
      return { id: 'because', about: (work?.get('title') as string) ?? '', workIds: ordered.slice(0, LIMIT) }
    }
    return null
  }

  /** Unread audiobooks under five hours. */
  private async quickListens(): Promise<string[]> {
    const short = await Edition.findAll({
      attributes: ['workId'],
      where: { format: 'audiobook', durationSec: { [Op.gt]: 0, [Op.lte]: 5 * 3600 } },
      include: [{ model: Holding, as: 'holdings', attributes: ['id'], required: true }],
      limit: 5000
    })
    const ids = [...new Set(short.map((e) => e.get('workId') as string))]
    const unread = await this.ids({ status: 'unread' }, { ids: ids.slice(0, 3000), limit: 300, order: [['id', 'ASC']] })
    return seededShuffle(unread, today() + 7).slice(0, LIMIT)
  }

  private async shelf(shelfId: string): Promise<HomeRow | null> {
    const shelf = await ReadingShelf.findOne({ where: { id: shelfId, userId: this.userId } })
    if (!shelf) return null
    const q = shelfQuery(shelf, this.userId, this.access)
    const rows = await Work.findAll({ attributes: ['id'], where: q.where, order: q.order as never, limit: LIMIT })
    return { id: `shelf:${shelfId}`, about: shelf.get('name') as string, link: { shelfId }, workIds: rows.map((w) => w.get('id') as string) }
  }
}

/** The person's own shelves, for the layout. */
export async function shelfIdsOf(userId: string) {
  return (await ReadingShelf.findAll({ attributes: ['id'], where: { userId }, order: [['createdAt', 'ASC']] })).map((s) => s.get('id') as string)
}
