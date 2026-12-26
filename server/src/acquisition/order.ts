import { WantedItem, type AcquireFormat } from '../model/index.js'
import { hasLocalCopy, loadWork, want } from './wanted.js'

// "The audiobook first, the ebook if none turns up": the second format points at the first and
// is left alone until the first has had its hours.

const HOUR = 3_600_000
const name = (format: unknown) => (format === 'audiobook' ? 'audiobook' : 'ebook')

/**
 * Why an automatic search leaves this format alone for now, or null when it may go ahead. When
 * the preferred format has arrived, this one stops being wanted.
 */
export async function orderHold(wanted: WantedItem, now = Date.now()): Promise<string | null> {
  const id = wanted.get('preferId') as string | null
  const first = id ? await WantedItem.findByPk(id) : null
  if (!first || first.get('status') === 'ignored') return null
  const work = await loadWork(first.get('workId') as string)
  if (first.get('status') === 'imported' || (work && hasLocalCopy(work, first.get('format') as AcquireFormat))) {
    if (wanted.get('status') !== 'grabbed') await wanted.update({ status: 'ignored' })
    return `The ${name(first.get('format'))} arrived`
  }
  const waiting = `Waiting for the ${name(first.get('format'))}`
  if (first.get('status') !== 'wanted' || !first.get('lastSearchedAt')) return waiting
  // A book not out yet has no hours running.
  const released = Date.parse((first.get('releaseDate') as string | null) ?? '') || 0
  const from = Math.max(new Date((wanted.get('holdFrom') as Date | null) ?? 0).getTime(), released)
  return now - from < (wanted.get('holdHours') as number) * HOUR ? waiting : null
}

/** Wants another format of the same book, to be searched for only if this one finds nothing in time. */
export async function setFallback(first: WantedItem, format: AcquireFormat, hours: number) {
  if (!['ebook', 'audiobook'].includes(format) || format === first.get('format') || !['ebook', 'audiobook'].includes(first.get('format') as string))
    throw new Error('An audiobook can fall back to the ebook, and an ebook to the audiobook')
  if (!Number.isInteger(hours) || hours < 0 || hours > 720) throw new Error('Hours must be a whole number from 0 to 720')
  if (!['wanted', 'upcoming', 'grabbed'].includes(first.get('status') as string)) throw new Error('Only a book still wanted can have a fallback')
  const work = await loadWork(first.get('workId') as string)
  if (work && hasLocalCopy(work, format)) throw new Error('That format is already in the library')
  const second = await want({ workId: first.get('workId') as string, format, libraryId: first.get('libraryId') as string | null, releaseDate: first.get('releaseDate') as string | null })
  const linked = second.get('preferId') === first.get('id')
  await second.update({ preferId: first.get('id'), holdHours: hours, holdFrom: linked ? second.get('holdFrom') : new Date() })
  // Chosen the other way round before: one of the two has to go first.
  if (first.get('preferId') === second.get('id')) await first.update({ preferId: null, holdHours: null, holdFrom: null })
  return second
}

/** Takes the fallback away. Wanted only as a fallback, the other format is no longer wanted. */
export async function clearFallback(first: WantedItem) {
  for (const second of await WantedItem.findAll({ where: { preferId: first.get('id') } })) {
    const own = second.get('followId') || second.get('requestId')
    await second.update({ preferId: null, holdHours: null, holdFrom: null, ...(!own && ['wanted', 'upcoming'].includes(second.get('status') as string) ? { status: 'ignored' } : {}) })
  }
}
