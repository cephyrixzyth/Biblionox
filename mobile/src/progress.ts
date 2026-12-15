import { worthRetrying, type BiblionoxClient, type PodcastEpisode, type ProgressInfo, type ProgressUpdate } from '@biblionox/api-client'
import { episodeKey } from './player/book'
import { deviceName } from './session'
import { kv } from './storage'

const QUEUE_KEY = 'progress.queue'
const LOCAL_KEY = 'progress.local.'

type Pending = ProgressUpdate & { queuedAt: string }

const readQueue = () => kv.get<Pending[]>(QUEUE_KEY, [])
const writeQueue = (q: Pending[]) => kv.set(QUEUE_KEY, q.slice(-200))

export function pendingCount(): number {
  return new Set(readQueue().map((p) => p.holdingId)).size + Object.keys(readEpisodes()).length
}

/** The last position this device saw for a holding, for when the server can't be reached. */
export function localPosition(holdingId: string): (ProgressUpdate & { at?: string }) | null {
  return kv.get<(ProgressUpdate & { at?: string }) | null>(LOCAL_KEY + holdingId, null)
}

/** Whichever is newer: the server's position or the one saved on this device. */
export function bestPosition(holdingId: string, server: ProgressInfo | undefined): { fraction: number; positionSec: number | null; locator: string | null } {
  const local = localPosition(holdingId)
  if (local && (!server || (local.at && local.at > server.at))) return { fraction: local.fraction, positionSec: local.positionSec ?? null, locator: local.locator ?? null }
  if (server) return { fraction: server.fraction, positionSec: server.positionSec, locator: server.locator }
  return { fraction: 0, positionSec: null, locator: null }
}

/** Sends positions saved while offline. Only the newest entry per holding is kept. */
export async function flushQueue(client: BiblionoxClient): Promise<void> {
  await flushEpisodes(client)
  const q = readQueue()
  if (!q.length) return
  const latest = new Map<string, Pending>()
  // Earlier versions could queue a place without a fraction, which the server never takes.
  for (const p of q) if (Number.isFinite(p.fraction)) latest.set(p.holdingId, p)
  const left: Pending[] = []
  for (const p of latest.values()) {
    try {
      await client.saveProgress({ holdingId: p.holdingId, fraction: p.fraction, positionSec: p.positionSec, locator: p.locator, finished: p.finished, device: p.device, at: p.at ?? p.queuedAt })
    } catch (err) {
      // A place the server refuses (the book was removed, say) would be refused forever.
      if (worthRetrying(err)) left.push(p)
    }
  }
  // Places queued while these were being sent stay in the queue.
  const sent = new Set(q.map((p) => `${p.holdingId}|${p.queuedAt}`))
  writeQueue([...left, ...readQueue().filter((p) => !sent.has(`${p.holdingId}|${p.queuedAt}`))])
}

const EPISODE_KEY = 'progress.episodes'
type EpisodePlace = { positionSec: number; durationSec: number | null; finished: boolean; at: string }
const readEpisodes = () => kv.get<Record<string, EpisodePlace>>(EPISODE_KEY, {})

/** Sends episode places saved while offline, unless another device has saved a newer one since. */
export async function flushEpisodes(client: BiblionoxClient): Promise<void> {
  for (const [id, place] of Object.entries(readEpisodes())) {
    try {
      const { progress } = await client.podcastEpisode(id)
      if (!progress || progress.updatedAt < place.at) await client.saveEpisodeProgress(id, { positionSec: place.positionSec, durationSec: place.durationSec, finished: place.finished, device: deviceName() })
    } catch (e) {
      // Gone from the server: nothing left to send. Anything else waits for the next try.
      if ((e as { status?: number }).status !== 404) continue
    }
    const left = readEpisodes()
    if (left[id]?.at === place.at) {
      delete left[id]
      kv.set(EPISODE_KEY, left)
    }
  }
}

/** Saves the place in a podcast episode, the same way progressSaver does for a book. */
export function episodeSaver(client: BiblionoxClient, episodeId: string, intervalMs = 10000): ProgressSaver {
  let pending: EpisodePlace | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let last = 0

  async function send() {
    timer = null
    if (!pending) return
    const place = pending
    pending = null
    last = Date.now()
    const { at, ...input } = place
    try {
      await client.saveEpisodeProgress(episodeId, { ...input, device: deviceName() })
      const left = readEpisodes()
      // This newer place replaces one that was waiting.
      if (left[episodeId] && left[episodeId].at <= at) {
        delete left[episodeId]
        kv.set(EPISODE_KEY, left)
      }
      await flushEpisodes(client)
    } catch {
      kv.set(EPISODE_KEY, { ...readEpisodes(), [episodeId]: place })
    }
  }

  return {
    update(u) {
      const at = new Date().toISOString()
      const positionSec = u.positionSec ?? 0
      pending = { positionSec, durationSec: u.fraction > 0 && positionSec ? positionSec / u.fraction : null, finished: !!u.finished, at }
      kv.set(LOCAL_KEY + episodeKey(episodeId), { ...u, holdingId: episodeKey(episodeId), at })
      if (timer) return
      timer = setTimeout(send, Math.max(0, intervalMs - (Date.now() - last)))
    },
    flush() {
      if (timer) clearTimeout(timer)
      return send()
    }
  }
}

/** Where to pick an episode up: the newer of the server's place and this phone's. Finished episodes start over. */
export function episodePlace(e: Pick<PodcastEpisode, 'id' | 'progress'>): { positionSec: number; finished: boolean } {
  const local = localPosition(episodeKey(e.id))
  if (local && (!e.progress || (local.at && local.at > e.progress.updatedAt))) return { positionSec: local.finished ? 0 : (local.positionSec ?? 0), finished: !!local.finished }
  return { positionSec: e.progress && !e.progress.finished ? e.progress.positionSec : 0, finished: !!e.progress?.finished }
}

/** Forgets this phone's place, for "mark played" and "mark unplayed". */
export function forgetEpisode(episodeId: string) {
  kv.remove(LOCAL_KEY + episodeKey(episodeId))
  const left = readEpisodes()
  delete left[episodeId]
  kv.set(EPISODE_KEY, left)
}

export interface ProgressSaver {
  update(u: Omit<ProgressUpdate, 'holdingId' | 'device'>): void
  flush(): Promise<void>
}

/**
 * Saves a reading or listening position at most every `intervalMs`, and at once on flush().
 * Failed saves wait in a local queue and go out with the next successful save.
 */
export function progressSaver(client: BiblionoxClient, holdingId: string, intervalMs = 5000): ProgressSaver {
  let pending: ProgressUpdate | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let last = 0

  async function send() {
    timer = null
    if (!pending) return
    const update = pending
    pending = null
    last = Date.now()
    try {
      await client.saveProgress(update)
      await flushQueue(client)
    } catch (err) {
      if (worthRetrying(err)) writeQueue([...readQueue(), { ...update, queuedAt: new Date().toISOString() }])
    }
  }

  return {
    update(u) {
      // A reader can report a place before its page has a size. The server refuses it, and it
      // would take the turn of the real place that follows.
      if (!Number.isFinite(u.fraction)) return
      pending = { ...u, holdingId, device: deviceName(), at: new Date().toISOString() }
      kv.set(LOCAL_KEY + holdingId, pending)
      if (timer) return
      timer = setTimeout(send, Math.max(0, intervalMs - (Date.now() - last)))
    },
    flush() {
      if (timer) clearTimeout(timer)
      return send()
    }
  }
}
