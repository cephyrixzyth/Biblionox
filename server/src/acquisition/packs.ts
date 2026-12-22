import { linkSync, mkdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { copyIntoPlace } from '../library/place.js'
import { Op, type Sequelize } from 'sequelize'
import type { ComicInfo } from '../comics/comicinfo.js'
import { offload } from '../jobs/offload.js'
import { readChapterNumber } from '../comics/numbers.js'
import { DEFAULT_TEMPLATE, renderTemplate, safeSegment } from '../housekeeping/template.js'
import { pathHash } from '../library/paths.js'
import { Edition, File, Holding, Library, WantedItem, Work, WorkSeries } from '../model/index.js'
import { freeName } from './import.js'
import { bookOf, loadWork } from './wanted.js'

/**
 * Packs: one download holding many issues of a series ("v01-14", "#001-144"). The issue the
 * download was grabbed for is filed as usual; every other issue in the pack is matched against
 * the wanted issues of the same series and filed too.
 */

const ext = (f: string) => path.extname(f).slice(1).toLowerCase()

/** The issue or volume number of a comic file: its ComicInfo.xml first, then its name. */
export async function numberOfFile(file: string): Promise<number | undefined> {
  const tagged = ext(file) === 'cbz' ? (await offload<ComicInfo | null>('comics/comicinfo', 'comicInfoFromCbz', [file]))?.Number : undefined
  if (tagged && Number.isFinite(Number(tagged))) return Number(tagged)
  const name = path.basename(file, path.extname(file)).replace(/\((?:19|20)\d{2}\)/g, ' ')
  return readChapterNumber(name).number
}

/** The file in the pack for the issue at this position, if the pack has exactly one. */
export async function pickPackFile(files: string[], position: string | undefined): Promise<string | undefined> {
  const want = Number(position)
  if (!position || !Number.isFinite(want)) return undefined
  const hits: string[] = []
  for (const f of files) if ((await numberOfFile(f)) === want) hits.push(f)
  return hits.length === 1 ? hits[0] : undefined
}

export interface PackMatch {
  file: string
  wanted: WantedItem
}

/** Other files of the pack that are wanted issues of the same series. */
export async function packMatches(work: Work, files: string[]): Promise<PackMatch[]> {
  const link = ((work.get('seriesLinks') as WorkSeries[]) ?? [])[0]
  if (!link || !files.length) return []
  const siblings = await WorkSeries.findAll({ where: { seriesId: link.get('seriesId'), workId: { [Op.ne]: work.get('id') } } })
  if (!siblings.length) return []
  const byNumber = new Map<number, string>()
  for (const s of siblings) {
    const n = Number(s.get('position'))
    if (Number.isFinite(n) && !byNumber.has(n)) byNumber.set(n, s.get('workId') as string)
  }
  const wanted = await WantedItem.findAll({ where: { workId: { [Op.in]: [...byNumber.values()] }, format: 'comic', status: { [Op.in]: ['wanted', 'upcoming', 'grabbed'] } } })
  const wantedByWork = new Map(wanted.map((w) => [w.get('workId') as string, w]))
  const out: PackMatch[] = []
  const used = new Set<string>()
  for (const file of files) {
    const n = await numberOfFile(file)
    const workId = n === undefined ? undefined : byNumber.get(n)
    const w = workId ? wantedByWork.get(workId) : undefined
    if (w && !used.has(workId!)) {
      used.add(workId!)
      out.push({ file, wanted: w })
    }
  }
  return out
}

/** Files one matched issue of a pack: hard-linked into the library like the main import. */
export async function fileFromPack(sequelize: Sequelize, library: Library, match: PackMatch): Promise<string | null> {
  if (ext(match.file) === 'cbz' && !(await offload<number | null>('acquisition/media', 'cbzImageCount', [match.file]))) return null
  const work = await loadWork(match.wanted.get('workId') as string)
  if (!work) return null
  const book = bookOf(work)
  const root = ((library.get('folders') as string[]) ?? [])[0]
  const template = ((library.get('settings') as { template?: string })?.template || DEFAULT_TEMPLATE).trim()
  const folder = path.join(
    root,
    ...renderTemplate(template, { author: book.authors[0], authors: book.authors.join(', '), title: book.title, series: book.series, position: book.position, year: book.year ? String(book.year) : undefined, format: 'comic' })
  )
  mkdirSync(folder, { recursive: true })
  const to = freeName(folder, `${safeSegment(book.title) || 'Issue'}.${ext(match.file)}`)
  try {
    linkSync(match.file, to)
  } catch {
    await copyIntoPlace(match.file, to)
  }
  await sequelize.transaction(async (transaction) => {
    const edition = await Edition.create({ workId: work.get('id'), format: 'comic' }, { transaction })
    const h = await Holding.create({ kind: 'local', libraryId: library.get('id'), folder, editionId: edition.get('id') }, { transaction })
    await File.create(
      { holdingId: h.get('id'), path: to, pathHash: pathHash(to), size: statSync(to).size, mime: ext(to) === 'cbz' ? 'application/vnd.comicbook+zip' : undefined, mtime: new Date() },
      { transaction }
    )
  })
  match.wanted.set('status', 'imported')
  await match.wanted.save()
  await Work.update({ status: 'available' }, { where: { id: work.get('id') } })
  return to
}
