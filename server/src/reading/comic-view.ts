import { Edition, Holding, Library, ReadingView, Series, WorkSeries } from '../model/index.js'
import { effectiveBook } from '../library/book-metadata.js'

/**
 * How one person likes a comic shown. A book's own choice wins over its series', setting by
 * setting; what neither says comes from the book (right to left for manga) and then the device.
 */

export interface ComicView {
  layout?: 'single' | 'double' | 'shifted' | 'webtoon'
  rtl?: boolean
  crop?: boolean
  /** One panel at a time, enlarged. */
  panels?: boolean
  /** How much of the reader's width a long strip takes, in percent. */
  width?: number
  fit?: 'screen' | 'width' | 'height' | 'original'
  /** Pages turned on their side or upside down, by page number from 0. A book's own, never a series'. */
  rotate?: Record<string, number>
}

const LAYOUTS = ['single', 'double', 'shifted', 'webtoon']
const FITS = ['screen', 'width', 'height', 'original']

/** Only the settings there are, each with a value it can hold; anything else is refused. */
export function cleanView(raw: unknown): ComicView {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('view must be an object')
  const v = raw as Record<string, unknown>
  const out: ComicView = {}
  if (v.layout !== undefined) {
    if (!LAYOUTS.includes(v.layout as string)) throw new Error(`layout must be one of ${LAYOUTS.join(', ')}`)
    out.layout = v.layout as ComicView['layout']
  }
  for (const key of ['rtl', 'crop', 'panels'] as const) {
    if (v[key] === undefined) continue
    if (typeof v[key] !== 'boolean') throw new Error(`${key} must be true or false`)
    out[key] = v[key] as boolean
  }
  if (v.width !== undefined) {
    if (typeof v.width !== 'number' || !Number.isInteger(v.width) || v.width < 15 || v.width > 100) throw new Error('width must be a whole number from 15 to 100')
    out.width = v.width
  }
  if (v.fit !== undefined) {
    if (!FITS.includes(v.fit as string)) throw new Error(`fit must be one of ${FITS.join(', ')}`)
    out.fit = v.fit as ComicView['fit']
  }
  if (v.rotate !== undefined) {
    const turns = v.rotate && typeof v.rotate === 'object' && !Array.isArray(v.rotate) ? Object.entries(v.rotate) : null
    if (!turns || turns.length > 500 || !turns.every(([page, by]) => /^\d{1,5}$/.test(page) && [90, 180, 270].includes(by as number)))
      throw new Error('rotate must give 90, 180 or 270 for page numbers')
    out.rotate = v.rotate as Record<string, number>
  }
  return out
}

/** The series a book belongs to for reading: its first ordinary series, never a story arc. */
export async function mainSeries(workId: string): Promise<Series | null> {
  const links = await WorkSeries.findAll({ where: { workId }, include: [{ model: Series, as: 'series', required: true, where: { kind: 'series' } }] })
  const series = links.map((l) => l.get('series') as Series).sort((a, b) => String(a.get('name')).localeCompare(String(b.get('name'))))
  return series[0] ?? null
}

/** The work and library of a holding. */
export async function holdingPlace(holdingId: string): Promise<{ workId: string; libraryType: string | null }> {
  const holding = await Holding.findByPk(holdingId, {
    include: [
      { model: Edition, as: 'edition', attributes: ['workId'] },
      { model: Library, as: 'library', attributes: ['type'] }
    ]
  })
  if (!holding) throw Object.assign(new Error('Not found'), { status: 404 })
  return { workId: (holding.get('edition') as Edition).get('workId') as string, libraryType: ((holding.get('library') as Library | null)?.get('type') as string | undefined) ?? null }
}

const row = (userId: string, scope: 'book' | 'series', targetId: string) => ReadingView.findOne({ where: { userId, scope, targetId } })
const saved = (r: ReadingView | null) => (r ? (r.get('settings') as ComicView) : null)

export async function viewFor(userId: string, holdingId: string) {
  const { workId, libraryType } = await holdingPlace(holdingId)
  const series = await mainSeries(workId)
  // What the book says about itself (or what someone corrected) beats the kind of library.
  const marked = (await effectiveBook(workId, [])).rightToLeft
  return {
    book: saved(await row(userId, 'book', workId)),
    series: series ? { id: series.get('id') as string, name: series.get('name') as string, view: saved(await row(userId, 'series', series.get('id') as string)) } : null,
    defaults: { rtl: marked ?? libraryType === 'manga' }
  }
}

async function write(userId: string, scope: 'book' | 'series', targetId: string, view: ComicView) {
  const existing = await row(userId, scope, targetId)
  const next = { ...(saved(existing) ?? {}), ...view }
  if (existing) await existing.set('settings', next).save()
  else await ReadingView.create({ userId, scope, targetId, settings: next })
}

/**
 * Saves the settings given. For a book they are added to what it had; for a series the book's own
 * choice is cleared too, so the book follows the series like the rest of it.
 */
export async function saveView(userId: string, holdingId: string, scope: unknown, raw: unknown) {
  if (scope !== 'book' && scope !== 'series') throw new Error('scope must be book or series')
  const view = cleanView(raw)
  const { workId } = await holdingPlace(holdingId)
  if (scope === 'book') await write(userId, 'book', workId, view)
  else {
    const series = await mainSeries(workId)
    if (!series) throw new Error('This book is not part of a series')
    const shared = { ...view }
    delete shared.rotate
    await write(userId, 'series', series.get('id') as string, shared)
    // Turned pages belong to this book alone, and stay.
    const own = await row(userId, 'book', workId)
    const rotate = saved(own)?.rotate
    if (rotate) await own!.set('settings', { rotate }).save()
    else await own?.destroy()
  }
  return viewFor(userId, holdingId)
}

/** Back to the defaults for this book and its series. */
export async function resetView(userId: string, holdingId: string) {
  const { workId } = await holdingPlace(holdingId)
  const series = await mainSeries(workId)
  await ReadingView.destroy({ where: { userId, scope: 'book', targetId: workId } })
  if (series) await ReadingView.destroy({ where: { userId, scope: 'series', targetId: series.get('id') as string } })
  return viewFor(userId, holdingId)
}
