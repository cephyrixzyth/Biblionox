import { Op } from 'sequelize'
import { BookRequest, ComicChapter, Download, Edition, Follow, Holding, WantedItem, WorkSeries, type ComicFollow, type FollowInfo } from '../model/index.js'
import { filterVisibleWorkIds, holdingAllowed, type Access } from './access.js'

// What a limited account sees of books that are followed, wanted or on their way. These may have
// no copy in any library yet, so the usual check (a copy in a library they may use) doesn't fit:
// the library the book is meant for stands in for it. Ratings and hidden tags count as ever.

/** The same person with every library: leaves only the rating and tag limits. */
const contentOnly = (a: Access): Access => ({ ...a, libraryIds: null, unrestricted: a.maxAge === null && !a.hiddenTags.length })

/** Accounts that only see books with an age rating. Comic sources and followed names have none. */
export const ratedOnly = (a: Access) => a.maxAge !== null && !a.includeUnrated

const chunks = <T>(list: T[]) => Array.from({ length: Math.ceil(list.length / 500) }, (_, i) => list.slice(i * 500, i * 500 + 500))

/** Refuses a library the account may not use. */
export function needLibrary(a: Access, libraryId: unknown) {
  if (libraryId && !holdingAllowed(a, String(libraryId))) throw new Error('Pick a library this account can use')
}

interface Listed {
  workId: string | null
  libraryId: string | null
  /** Asked for by this person, so the library doesn't matter. */
  mine?: boolean
}

/** For each book, whether this person may see that it is listed. */
export async function listedVisible(a: Access, items: Listed[]): Promise<boolean[]> {
  if (a.unrestricted) return items.map(() => true)
  const ids = [...new Set(items.map((i) => i.workId).filter((x): x is string => !!x))]
  const content = new Set(await filterVisibleWorkIds(contentOnly(a), ids))
  const full = new Set(await filterVisibleWorkIds(a, ids))
  const owned = new Set<string>()
  if (a.libraryIds) {
    for (const part of chunks(ids)) {
      const rows = await Edition.findAll({ where: { workId: { [Op.in]: part } }, attributes: ['workId'], include: [{ model: Holding, as: 'holdings', attributes: ['id'], required: true }] })
      for (const e of rows) owned.add(e.get('workId') as string)
    }
  }
  return items.map((i) => {
    if (!i.workId || !content.has(i.workId)) return false
    return i.mine || full.has(i.workId) || (!owned.has(i.workId) && holdingAllowed(a, i.libraryId))
  })
}

export async function visibleWanted(a: Access, rows: WantedItem[]): Promise<WantedItem[]> {
  if (a.unrestricted || !rows.length) return rows
  const mine = new Set((await BookRequest.findAll({ where: { userId: a.userId }, attributes: ['id'] })).map((r) => r.get('id') as string))
  const ok = await listedVisible(
    a,
    rows.map((w) => ({ workId: w.get('workId') as string, libraryId: w.get('libraryId') as string | null, mine: mine.has(w.get('requestId') as string) }))
  )
  return rows.filter((_, i) => ok[i])
}

export async function visibleDownloads(a: Access, rows: Download[]): Promise<Download[]> {
  if (a.unrestricted || !rows.length) return rows
  const ids = [...new Set(rows.map((d) => d.get('wantedId') as string | null).filter((x): x is string => !!x))]
  const wanted = new Map<string, WantedItem>()
  for (const part of chunks(ids)) for (const w of await WantedItem.findAll({ where: { id: { [Op.in]: part } } })) wanted.set(w.get('id') as string, w)
  const seen = new Set((await visibleWanted(a, [...wanted.values()])).map((w) => w.get('id') as string))
  const direct = await listedVisible(a, rows.map((d) => ({ workId: (d.get('workId') as string | null) ?? null, libraryId: null })))
  return rows.filter((d, i) => direct[i] || seen.has(d.get('wantedId') as string))
}

/**
 * Whether a person may see names that stand for several books: yes when they may see at least
 * one of them. With no books yet there is nothing to judge by, which counts as unrated.
 */
async function groupsVisible(a: Access, groups: Map<string, string[]>): Promise<(key: string | null) => boolean> {
  const ids = [...new Set([...groups.values()].flat())]
  const seen = new Set(await filterVisibleWorkIds(contentOnly(a), ids))
  return (key) => {
    const works = (key && groups.get(key)) || []
    return works.length ? works.some((w) => seen.has(w)) : !ratedOnly(a)
  }
}

async function worksBySeries(seriesIds: (string | null)[]) {
  const out = new Map<string, string[]>()
  for (const part of chunks([...new Set(seriesIds.filter((x): x is string => !!x))])) {
    for (const l of await WorkSeries.findAll({ where: { seriesId: { [Op.in]: part } }, attributes: ['seriesId', 'workId'] })) {
      const key = l.get('seriesId') as string
      out.set(key, [...(out.get(key) ?? []), l.get('workId') as string])
    }
  }
  return out
}

const libraryFits = (a: Access, f: ComicFollow | Follow) => holdingAllowed(a, f.get('libraryId') as string | null) || (!f.get('libraryId') && f.get('createdBy') === a.userId)

export async function visibleComicFollows<T extends ComicFollow>(a: Access, rows: T[]): Promise<T[]> {
  if (a.unrestricted || !rows.length) return rows
  const shown = await groupsVisible(a, await worksBySeries(rows.map((f) => f.get('seriesId') as string | null)))
  return rows.filter((f) => {
    const genres = ((f.get('info') as FollowInfo | null)?.genres ?? []).map((g) => g.toLowerCase())
    return libraryFits(a, f) && !genres.some((g) => a.hiddenTags.includes(g)) && shown(f.get('seriesId') as string | null)
  })
}

/** Leaves out chapters filed as a book this person may not see. */
export async function visibleChapters(a: Access, rows: ComicChapter[]): Promise<ComicChapter[]> {
  if (a.unrestricted || !rows.length) return rows
  const ids = [...new Set(rows.map((r) => r.get('workId') as string | null).filter((x): x is string => !!x))]
  const seen = new Set(await filterVisibleWorkIds(contentOnly(a), ids))
  return rows.filter((r) => !r.get('workId') || seen.has(r.get('workId') as string))
}

/** Followed authors and series. Those found through wanted books are judged by the books they brought in. */
export async function visibleFollows(a: Access, rows: Follow[]): Promise<Follow[]> {
  if (a.unrestricted || !rows.length) return rows
  const groups = new Map<string, string[]>()
  const add = (id: string, works: string[]) => groups.set(id, [...(groups.get(id) ?? []), ...works])
  const bySeries = await worksBySeries(rows.map((f) => f.get('seriesId') as string | null))
  for (const f of rows) add(f.get('id') as string, bySeries.get(f.get('seriesId') as string) ?? [])
  for (const part of chunks(rows.map((f) => f.get('id') as string))) {
    for (const w of await WantedItem.findAll({ where: { followId: { [Op.in]: part } }, attributes: ['followId', 'workId'] })) add(w.get('followId') as string, [w.get('workId') as string])
  }
  const shown = await groupsVisible(a, groups)
  return rows.filter((f) => libraryFits(a, f) && shown(f.get('id') as string))
}
