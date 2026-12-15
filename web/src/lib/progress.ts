import { worthRetrying, type BiblionoxClient, type ProgressUpdate } from '@biblionox/api-client'
import { deviceName } from '../session'
import { isIncognito } from './incognito'

const QUEUE_KEY = 'biblionox.progressQueue'
const LOCAL_KEY = 'biblionox.position.'

type Pending = ProgressUpdate & { queuedAt: string }

function readQueue(): Pending[] {
  try {
    return JSON.parse(localStorage.getItem(QUEUE_KEY) ?? '[]')
  } catch {
    return []
  }
}

function writeQueue(q: Pending[]) {
  localStorage.setItem(QUEUE_KEY, JSON.stringify(q.slice(-200)))
}

/** The last position this browser saw for a holding, for when the server can't be reached. */
export function localPosition(holdingId: string): ProgressUpdate | null {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_KEY + holdingId) ?? 'null')
  } catch {
    return null
  }
}

/** Sends progress saved while offline. Only the newest entry per holding is kept. */
export async function flushQueue(client: BiblionoxClient): Promise<void> {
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

/**
 * Saves reading or listening position at most every `intervalMs`, and at once on flush().
 * Failed saves wait in a local queue and go out on the next successful save.
 */
export function progressSaver(client: BiblionoxClient, holdingId: string, intervalMs = 5000) {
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
    update(u: Omit<ProgressUpdate, 'holdingId' | 'device'>) {
      // A reader can report a place before its page has a size. The server refuses it, and it
      // would take the turn of the real place that follows.
      if (!Number.isFinite(u.fraction)) return
      if (isIncognito(holdingId)) return
      pending = { ...u, holdingId, device: deviceName(), at: new Date().toISOString() }
      localStorage.setItem(LOCAL_KEY + holdingId, JSON.stringify(pending))
      if (timer) return
      timer = setTimeout(send, Math.max(0, intervalMs - (Date.now() - last)))
    },
    flush() {
      if (timer) clearTimeout(timer)
      return send()
    }
  }
}
