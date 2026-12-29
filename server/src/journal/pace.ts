import { Op } from 'sequelize'
import { settingsFor } from '../library/listening.js'
import { latestEvents } from '../library/progress.js'
import { BookTextFile, Edition, File, Holding, ReadingSession } from '../model/index.js'

/**
 * How long is left in a book, from the person's own sittings. Positions are shares of a book, so
 * one book's pace only carries to another through the size of their text: the search index's
 * passages, or a page count. With too little to go on there is no estimate, which is better than a
 * wrong one.
 */

/** Timed reading needed before a book's own pace, or the average across books, means anything. */
const BOOK_SECONDS = 10 * 60
const BOOK_SHARE = 0.02
export const AVERAGE_SECONDS = 30 * 60
/** A sitting shorter than this says little about pace. */
const SITTING_SECONDS = 30
/** Faster than this is skipping through, not reading (about 700 words a minute). */
const MAX_CHARS_PER_SECOND = 60
/** For books of unknown size: the shortest believable time to read the whole of one. */
const FASTEST_BOOK_SECONDS = 10 * 60
const FASTEST_COMIC_SECONDS = 2 * 60
const CHARS_PER_PASSAGE = 1100
export const CHARS_PER_PAGE = 1800
/** Days of recent sittings the finish date goes by. */
const RECENT_DAYS = 14
const RECENT_SECONDS = 10 * 60
const DAY = 86_400_000

export interface Estimate {
  holdingId: string
  workId: string
  format: string
  fraction: number
  finished: boolean
  /** The whole book at this person's pace; the rest follows from where they are. */
  secondsForBook: number
  secondsLeft: number
  finishInDays: number | null
  /** What it goes by: this book's sittings, the pace across books, or the audio's own length. */
  basis: 'book' | 'average' | 'audio'
}

interface Sitting {
  workId: string
  format: string
  kind: string
  startedAt: number
  seconds: number
  gain: number
}

interface Copy {
  holdingId: string
  workId: string
  format: string
  editionSeconds: number
  pageCount: number | null
}

async function copiesOf(holdingIds: string[]): Promise<Map<string, Copy>> {
  const out = new Map<string, Copy>()
  for (let i = 0; i < holdingIds.length; i += 500) {
    const rows = await Holding.findAll({
      attributes: ['id'],
      where: { id: { [Op.in]: holdingIds.slice(i, i + 500) } },
      include: [{ model: Edition, as: 'edition', attributes: ['workId', 'format', 'durationSec', 'pageCount'] }]
    })
    for (const h of rows) {
      const e = h.get('edition') as Edition
      out.set(h.get('id') as string, {
        holdingId: h.get('id') as string,
        workId: e.get('workId') as string,
        format: e.get('format') as string,
        editionSeconds: (e.get('durationSec') as number | null) ?? 0,
        pageCount: (e.get('pageCount') as number | null) ?? null
      })
    }
  }
  return out
}

async function sittingsOf(userId: string): Promise<Sitting[]> {
  const rows = (await ReadingSession.findAll({
    attributes: ['holdingId', 'kind', 'startedAt', 'seconds', 'fromFraction', 'toFraction'],
    where: { userId, seconds: { [Op.gte]: SITTING_SECONDS } },
    order: [['startedAt', 'DESC']],
    limit: 3000,
    raw: true
  })) as unknown as { holdingId: string; kind: string; startedAt: Date; seconds: number; fromFraction: number | null; toFraction: number | null }[]
  const copies = await copiesOf([...new Set(rows.map((r) => r.holdingId))])
  return rows.flatMap((r) => {
    const c = copies.get(r.holdingId)
    if (!c) return []
    const gain = (r.toFraction ?? 0) - (r.fromFraction ?? 0)
    return [{ workId: c.workId, format: c.format, kind: r.kind, startedAt: new Date(r.startedAt).getTime(), seconds: r.seconds, gain }]
  })
}

/** Characters of text in each work that has a known size. */
async function sizesOf(workIds: string[], pageCounts: Map<string, number>): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  for (let i = 0; i < workIds.length; i += 500) {
    const rows = await BookTextFile.findAll({ attributes: ['workId', 'passages'], where: { workId: { [Op.in]: workIds.slice(i, i + 500) }, status: 'done' } })
    // The same book in two files counts once: the longer reading of it.
    for (const r of rows) {
      const id = r.get('workId') as string
      out.set(id, Math.max(out.get(id) ?? 0, (r.get('passages') as number) * CHARS_PER_PASSAGE))
    }
  }
  for (const [id, pages] of pageCounts) if (!out.has(id) && pages > 0) out.set(id, pages * CHARS_PER_PAGE)
  return out
}

/** Whether a sitting's movement through the book could have been reading. */
function believable(s: Sitting, chars: number | undefined) {
  if (s.kind !== 'read' || s.gain <= 0) return false
  if (s.format === 'ebook' && chars) return (s.gain * chars) / s.seconds <= MAX_CHARS_PER_SECOND
  return s.gain / s.seconds <= 1 / (s.format === 'comic' ? FASTEST_COMIC_SECONDS : FASTEST_BOOK_SECONDS)
}

const total = (list: Sitting[], of: (s: Sitting) => number) => list.reduce((n, s) => n + of(s), 0)

/** Seconds spent in, and text covered of, ebooks of a known size. */
export async function sizedReading(userId: string): Promise<{ seconds: number; chars: number }> {
  const sittings = (await sittingsOf(userId)).filter((s) => s.format === 'ebook')
  const ids = [...new Set(sittings.map((s) => s.workId))]
  const pages = new Map<string, number>()
  for (let i = 0; i < ids.length; i += 500)
    for (const e of await Edition.findAll({ attributes: ['workId', 'pageCount'], where: { workId: { [Op.in]: ids.slice(i, i + 500) }, format: 'ebook' } })) {
      const n = e.get('pageCount') as number | null
      if (n) pages.set(e.get('workId') as string, n)
    }
  const sizes = await sizesOf(ids, pages)
  const read = sittings.filter((s) => sizes.has(s.workId) && believable(s, sizes.get(s.workId)))
  return { seconds: total(read, (s) => s.seconds), chars: total(read, (s) => s.gain * sizes.get(s.workId)!) }
}

/** Days until done at the rate of recent sittings, on this book if there are any, else on any. */
function daysToGo(sittings: Sitting[], workId: string, kind: string, secondsLeft: number, now: number): number | null {
  const recent = sittings.filter((s) => s.kind === kind && s.startedAt > now - RECENT_DAYS * DAY)
  const enough = (list: Sitting[]) => new Set(list.map((s) => new Date(s.startedAt).toDateString())).size >= 2 && total(list, (s) => s.seconds) >= RECENT_SECONDS
  const own = recent.filter((s) => s.workId === workId)
  const used = enough(own) ? own : enough(recent) ? recent : null
  if (!used || secondsLeft <= 0) return null
  const span = Math.min(RECENT_DAYS, Math.max(3, Math.ceil((now - Math.min(...used.map((s) => s.startedAt))) / DAY)))
  const days = Math.ceil(secondsLeft / (total(used, (s) => s.seconds) / span))
  return days > 365 ? null : days
}

/**
 * Estimates for these copies at the person's saved places. Copies with nothing to go on are left
 * out. Callers check that the person may see each copy.
 */
export async function estimatesFor(userId: string, holdingIds: string[], now = new Date()): Promise<Estimate[]> {
  if (!holdingIds.length) return []
  const copies = await copiesOf(holdingIds)
  const places = new Map((await latestEvents(userId, { holdingIds })).map((e) => [e.get('holdingId') as string, e]))
  const sittings = await sittingsOf(userId)
  const pages = new Map<string, number>()
  for (const c of copies.values()) if (c.format === 'ebook' && c.pageCount) pages.set(c.workId, c.pageCount)
  const sizes = await sizesOf([...new Set([...sittings.map((s) => s.workId), ...[...copies.values()].map((c) => c.workId)])], pages)

  const read = sittings.filter((s) => believable(s, sizes.get(s.workId)))
  const sized = read.filter((s) => s.format === 'ebook' && sizes.has(s.workId))
  const sizedSeconds = total(sized, (s) => s.seconds)
  const charsPerSecond = sizedSeconds >= AVERAGE_SECONDS ? total(sized, (s) => s.gain * sizes.get(s.workId)!) / sizedSeconds : null

  const out: Estimate[] = []
  for (const id of holdingIds) {
    const copy = copies.get(id)
    if (!copy || copy.format === 'physical') continue
    const place = places.get(id)
    const fraction = (place?.get('fraction') as number | undefined) ?? 0
    let secondsForBook = 0
    let basis: Estimate['basis']
    if (copy.format === 'audiobook') {
      const files = await File.findAll({ attributes: ['durationSec'], where: { holdingId: id } })
      const length = files.reduce((n, f) => n + ((f.get('durationSec') as number | null) ?? 0), 0) || copy.editionSeconds
      secondsForBook = length / (await settingsFor(userId, copy.workId)).effective.speed
      basis = 'audio'
    } else {
      const own = read.filter((s) => s.workId === copy.workId && s.format === copy.format)
      const seconds = total(own, (s) => s.seconds)
      const gain = total(own, (s) => s.gain)
      if (seconds >= BOOK_SECONDS && gain >= BOOK_SHARE) {
        secondsForBook = seconds / gain
        basis = 'book'
      } else {
        const chars = sizes.get(copy.workId)
        if (copy.format === 'ebook' && chars && charsPerSecond) secondsForBook = chars / charsPerSecond
        basis = 'average'
      }
    }
    if (!(secondsForBook > 0)) continue
    const secondsLeft = Math.round(secondsForBook * (1 - fraction))
    out.push({
      holdingId: id,
      workId: copy.workId,
      format: copy.format,
      fraction,
      finished: !!place?.get('finished'),
      secondsForBook: Math.round(secondsForBook),
      secondsLeft,
      finishInDays: daysToGo(sittings, copy.workId, copy.format === 'audiobook' ? 'listen' : 'read', secondsLeft, now.getTime()),
      basis
    })
  }
  return out
}
