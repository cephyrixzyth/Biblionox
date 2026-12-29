import path from 'node:path'
import { filterVisibleWorkIds, holdingAllowed, type Access } from '../auth/access.js'
import { Edition, File, Holding, Series, Work, WorkSeries } from '../model/index.js'
import { COMIC_EXT } from '../library/media-types.js'
import { holdingPlace, mainSeries } from './comic-view.js'

/**
 * The issue before and after the one being read: in a reading list when the book was opened from
 * one, else in its series. Books this person may not see, or has no copy of to open, are passed over.
 */

export interface Neighbour {
  workId: string
  holdingId: string
  title: string
  position: string | null
}

export interface Neighbours {
  /** The reading list the order comes from, when it is not the series. */
  list: { id: string; name: string } | null
  previous: Neighbour | null
  next: Neighbour | null
}

const ARCHIVE = new Set(COMIC_EXT)
const extension = (p: string) => path.extname(p).slice(1).toLowerCase()

/** The copy of a work the readers can open, if this person has one. A comic edition comes first. */
async function openable(access: Access, workId: string, format?: string): Promise<string | null> {
  const editions = await Edition.findAll({
    where: { workId, ...(format && { format }) },
    include: [{ model: Holding, as: 'holdings', include: [{ model: File, as: 'files' }] }]
  })
  const ordered = editions.slice().sort((a, b) => Number(b.get('format') === 'comic') - Number(a.get('format') === 'comic'))
  for (const e of ordered) {
    for (const h of (e.get('holdings') as Holding[]) ?? []) {
      if (h.get('kind') !== 'local' || !holdingAllowed(access, h.get('libraryId') as string | null)) continue
      if (format) {
        if (((h.get('files') as File[]) ?? []).length) return h.get('id') as string
        continue
      }
      const files = ((h.get('files') as File[]) ?? []).map((f) => extension(f.get('path') as string))
      // Outside a comic edition only a comic archive counts: a novel in the same series is not the next issue.
      if (files.some((x) => ARCHIVE.has(x) || (e.get('format') === 'comic' && (x === 'pdf' || x === 'epub')))) return h.get('id') as string
    }
  }
  return null
}

const place = (p: string | null) => {
  const n = parseFloat(p ?? '')
  return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER
}

/** With a format, the neighbours are the copies of that kind instead of comics. */
export async function neighboursFor(access: Access, holdingId: string, listId?: string, format?: string): Promise<Neighbours> {
  const { workId } = await holdingPlace(holdingId)
  let list: Series | null = listId ? await Series.findByPk(listId) : null
  if (list && (list.get('kind') === 'series' || !(await WorkSeries.count({ where: { seriesId: listId!, workId } })))) list = null
  const series = list ?? (await mainSeries(workId))
  const out: Neighbours = { list: list ? { id: list.get('id') as string, name: list.get('name') as string } : null, previous: null, next: null }
  if (!series) return out

  const links = await WorkSeries.findAll({ where: { seriesId: series.get('id') as string } })
  const seen = new Set(await filterVisibleWorkIds(access, links.map((l) => l.get('workId') as string)))
  const titles = new Map<string, string>()
  const ids = [...seen]
  for (let i = 0; i < ids.length; i += 500) {
    for (const w of await Work.findAll({ attributes: ['id', 'title'], where: { id: ids.slice(i, i + 500) } })) titles.set(w.get('id') as string, w.get('title') as string)
  }
  const order = links
    .map((l) => ({ workId: l.get('workId') as string, position: (l.get('position') as string | null) ?? null }))
    .filter((l) => seen.has(l.workId))
    .sort((a, b) => place(a.position) - place(b.position) || String(titles.get(a.workId)).localeCompare(String(titles.get(b.workId)), undefined, { numeric: true }))
  const at = order.findIndex((l) => l.workId === workId)
  if (at < 0) return out

  for (const [key, step] of [['previous', -1], ['next', 1]] as const) {
    for (let i = at + step; i >= 0 && i < order.length; i += step) {
      const found = await openable(access, order[i].workId, format)
      if (!found) continue
      out[key] = { workId: order[i].workId, holdingId: found, title: titles.get(order[i].workId) ?? '', position: order[i].position }
      break
    }
  }
  return out
}
