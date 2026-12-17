import { worthRetrying, type BiblionoxClient, type ProgressUpdate } from './index.js'

/** A reading or listening place that is waiting to be sent. */
export type PendingProgress = ProgressUpdate & { queuedAt: string }

/** A small synchronous key-value store: the browser's localStorage, or the phone's own. */
export interface ProgressStore {
  get<T>(key: string, fallback: T): T
  set(key: string, value: unknown): void
}

export interface ProgressQueueOptions {
  store: ProgressStore
  /** Where the waiting places are kept. */
  queueKey: string
  /** Prefix of the key for the last place seen on this device, followed by the holding id. */
  localPrefix: string
  /** Shown in the server's progress history as where a place came from. */
  deviceName(): string
  /** True for a book whose place should not be saved at all (private reading). */
  skip?(holdingId: string): boolean
}

export interface ProgressSaver {
  update(u: Omit<ProgressUpdate, 'holdingId' | 'device'>): void
  flush(): Promise<void>
}

/**
 * Saving places, the same way in the web app and the phone app: at most one save every few
 * seconds while reading, and a queue on the device for saves that could not be sent, which goes
 * out with the next save that works.
 */
export function createProgressQueue(options: ProgressQueueOptions) {
  const { store, queueKey, localPrefix } = options
  const readQueue = () => store.get<PendingProgress[]>(queueKey, [])
  const writeQueue = (q: PendingProgress[]) => store.set(queueKey, q.slice(-200))

  /** The last place this device saw for a holding, for when the server can't be reached. */
  function localPosition(holdingId: string): (ProgressUpdate & { at?: string }) | null {
    return store.get<(ProgressUpdate & { at?: string }) | null>(localPrefix + holdingId, null)
  }

  /** How many books have a place waiting to be sent. */
  function pendingHoldings(): number {
    return new Set(readQueue().map((p) => p.holdingId)).size
  }

  let flushing: Promise<void> | null = null
  let flushAgain = false

  /**
   * Sends places saved while offline. Only the newest entry per holding is sent. One flush at a
   * time: the connection coming back and a save going through often ask at once, and two flushes
   * side by side sent every waiting place twice and could put a sent place back in the queue.
   */
  function flushQueue(client: BiblionoxClient): Promise<void> {
    if (flushing) {
      flushAgain = true
      return flushing
    }
    flushing = (async () => {
      try {
        do {
          flushAgain = false
          await flushOnce(client)
        } while (flushAgain)
      } finally {
        flushing = null
      }
    })()
    return flushing
  }

  async function flushOnce(client: BiblionoxClient): Promise<void> {
    const q = readQueue()
    if (!q.length) return
    const latest = new Map<string, PendingProgress>()
    // Earlier versions could queue a place without a fraction, which the server never takes.
    for (const p of q) if (Number.isFinite(p.fraction)) latest.set(p.holdingId, p)
    const left: PendingProgress[] = []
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

  /**
   * Saves a reading or listening place at most every `intervalMs`, and at once on flush().
   * Failed saves wait in the queue and go out with the next successful save.
   */
  function progressSaver(client: BiblionoxClient, holdingId: string, intervalMs = 5000): ProgressSaver {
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
        if (options.skip?.(holdingId)) return
        pending = { ...u, holdingId, device: options.deviceName(), at: new Date().toISOString() }
        store.set(localPrefix + holdingId, pending)
        if (timer) return
        timer = setTimeout(send, Math.max(0, intervalMs - (Date.now() - last)))
      },
      flush() {
        if (timer) clearTimeout(timer)
        return send()
      }
    }
  }

  return { localPosition, pendingHoldings, flushQueue, progressSaver }
}
