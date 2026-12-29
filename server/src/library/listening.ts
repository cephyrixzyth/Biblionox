import { Op } from 'sequelize'
import { Edition, File, Holding, ListeningSetting, PlayQueueItem, Work } from '../model/index.js'

export const bad = (message: string) => Object.assign(new Error(message), { name: 'BadInput' })

/** Settings a person can keep as their defaults, or per book. */
export interface ListeningSettings {
  /** Playback speed, 0.5 to 3.5. */
  speed?: number
  /** Loudness, 1 (as recorded) to 3. */
  volumeBoost?: number
  /** Play quiet stretches faster. */
  skipSilence?: boolean
  /** Bring loud and quiet passages closer together. */
  evenLoudness?: boolean
  /** Go back a little after a pause, more the longer the pause. */
  smartRewind?: boolean
  /** Shaking the phone while the sleep timer runs down restarts it. */
  shakeToExtend?: boolean
  /** Seconds the skip buttons jump. */
  skipBack?: number
  skipForward?: number
  /** Play the next book in Up Next when one finishes. */
  autoAdvance?: boolean
  /** Go on to the next book of a series by itself, after a short countdown. */
  autoNextInSeries?: boolean
}

/** What applies when nothing is saved. */
export const DEFAULT_SETTINGS: Required<ListeningSettings> = {
  speed: 1,
  volumeBoost: 1,
  skipSilence: false,
  evenLoudness: false,
  smartRewind: true,
  shakeToExtend: true,
  skipBack: 30,
  skipForward: 30,
  autoAdvance: true,
  autoNextInSeries: false
}

/** Only how the sound itself is played makes sense per book. */
export const PER_BOOK_KEYS = ['speed', 'volumeBoost', 'skipSilence', 'evenLoudness'] as const

const NUMBERS: Record<string, [number, number]> = { speed: [0.5, 3.5], volumeBoost: [1, 3], skipBack: [5, 120], skipForward: [5, 120] }
const FLAGS = ['skipSilence', 'evenLoudness', 'smartRewind', 'shakeToExtend', 'autoAdvance', 'autoNextInSeries']

/**
 * Checks a settings patch. A key set to null removes it, so a book goes back to the defaults.
 * Returns the cleaned values and the keys to remove.
 */
export function cleanSettings(input: unknown, perBook: boolean): { set: ListeningSettings; remove: string[] } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('Settings must be an object')
  const set: Record<string, number | boolean> = {}
  const remove: string[] = []
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (perBook && !(PER_BOOK_KEYS as readonly string[]).includes(key)) throw bad(`${key} can't be set for one book`)
    if (value === null) {
      remove.push(key)
      continue
    }
    if (NUMBERS[key]) {
      const [min, max] = NUMBERS[key]
      if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw bad(`${key} must be a number from ${min} to ${max}`)
      set[key] = Math.round(value * 100) / 100
    } else if (FLAGS.includes(key)) {
      if (typeof value !== 'boolean') throw bad(`${key} must be true or false`)
      set[key] = value
    } else throw bad(`Unknown setting: ${key}`)
  }
  return { set: set as ListeningSettings, remove }
}

async function row(userId: string, workId: string | null) {
  return ListeningSetting.findOne({ where: { userId, workId }, order: [['createdAt', 'ASC']] })
}

/** A person's defaults, a book's overrides, and what the player should use. */
export async function settingsFor(userId: string, workId?: string | null) {
  const defaults = ((await row(userId, null))?.get('settings') ?? {}) as ListeningSettings
  const book = workId ? (((await row(userId, workId))?.get('settings') ?? {}) as ListeningSettings) : {}
  return { defaults, book, effective: { ...DEFAULT_SETTINGS, ...defaults, ...book } }
}

export async function saveSettings(userId: string, workId: string | null, input: unknown) {
  const { set, remove } = cleanSettings(input, workId !== null)
  const existing = await row(userId, workId)
  const next: Record<string, unknown> = { ...((existing?.get('settings') ?? {}) as Record<string, unknown>), ...set }
  for (const k of remove) delete next[k]
  if (existing) {
    if (!Object.keys(next).length && workId) await existing.destroy()
    else {
      await existing.update({ settings: next })
    }
  } else if (Object.keys(next).length) await ListeningSetting.create({ userId, workId, settings: next })
}

const AUDIO = /^audio\//

/**
 * The audiobook copy of a work to play: the one asked for when it is an audiobook copy of this
 * work, else the first audiobook copy with files. Null when the work has nothing to play.
 */
export async function audioHoldingOf(workId: string, holdingId?: string | null): Promise<string | null> {
  const playable = await audioHoldingsOf(workId)
  return holdingId && playable.includes(holdingId) ? holdingId : (playable[0] ?? null)
}

/** Every audiobook copy of a work that has something to play. */
export async function audioHoldingsOf(workId: string): Promise<string[]> {
  const editions = await Edition.findAll({
    where: { workId, format: 'audiobook' },
    include: [{ model: Holding, as: 'holdings', include: [{ model: File, as: 'files', attributes: ['id', 'mime', 'path'] }] }]
  })
  const playable = editions
    .flatMap((e) => (e.get('holdings') as Holding[]) ?? [])
    .filter((h) => ((h.get('files') as File[]) ?? []).some((f) => AUDIO.test((f.get('mime') as string) ?? '') || /\.(mp3|m4a|m4b|aac|ogg|opus|flac|wav)$/i.test(f.get('path') as string)))
  return playable.map((h) => h.get('id') as string)
}

export async function queueOf(userId: string) {
  return PlayQueueItem.findAll({ where: { userId }, order: [['position', 'ASC'], ['createdAt', 'ASC']] })
}

/** Writes positions 0..n-1 in the given order. */
export async function renumber(items: { get(k: string): unknown; set(k: string, v: unknown): void; save(): Promise<unknown> }[]) {
  for (const [i, item] of items.entries()) {
    if (item.get('position') === i) continue
    item.set('position', i)
    await item.save()
  }
}

/** Adds a book to Up Next (at the end, or next), moving it if it's already there. */
export async function enqueue(userId: string, workId: string, holdingId: string | null, next: boolean) {
  const items = await queueOf(userId)
  const existing = items.find((i) => i.get('workId') === workId)
  const rest = items.filter((i) => i !== existing)
  const item = existing ?? PlayQueueItem.build({ userId, workId, holdingId, position: 0 })
  if (holdingId) item.set('holdingId', holdingId)
  if (!existing) await item.save()
  else if (holdingId) await item.save()
  await renumber(next ? [item, ...rest] : [...rest, item])
  return item
}

/** Replaces Up Next with these books, in order (unplayable ones are left out). */
export async function replaceQueue(userId: string, workIds: string[]) {
  await PlayQueueItem.destroy({ where: { userId } })
  const seen = new Set<string>()
  let position = 0
  for (const workId of workIds) {
    if (seen.has(workId)) continue
    seen.add(workId)
    const holdingId = await audioHoldingOf(workId)
    if (!holdingId) continue
    await PlayQueueItem.create({ userId, workId, holdingId, position: position++ })
  }
}

/**
 * Takes the first book off Up Next, for the player to start. A book that just finished is
 * removed first, wherever it is in the list. Books that can no longer be played are dropped.
 */
/** Takes the next playable book off Up Next. allowed, when given, skips copies this person may no longer use. */
export async function advanceQueue(userId: string, finishedWorkId?: string, allowed?: (holdingId: string) => Promise<boolean>) {
  if (finishedWorkId) await PlayQueueItem.destroy({ where: { userId, workId: finishedWorkId } })
  for (;;) {
    const first = await PlayQueueItem.findOne({ where: { userId }, order: [['position', 'ASC'], ['createdAt', 'ASC']] })
    if (!first) return null
    await first.destroy()
    const workId = first.get('workId') as string
    const holdingId = await audioHoldingOf(workId, first.get('holdingId') as string | null)
    if (holdingId && (!allowed || (await allowed(holdingId)))) {
      await renumber(await queueOf(userId))
      return { workId, holdingId }
    }
  }
}

export async function worksExist(ids: string[]) {
  if (!ids.length) return new Set<string>()
  const rows = await Work.findAll({ attributes: ['id'], where: { id: { [Op.in]: ids } } })
  return new Set(rows.map((w) => w.get('id') as string))
}
