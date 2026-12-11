import type { BiblionoxClient, ProgressInfo, ProgressUpdate } from '@biblionox/api-client'
import { deviceName } from './session'
import { kv } from './storage'

const QUEUE_KEY = 'progress.queue'
const LOCAL_KEY = 'progress.local.'

type Pending = ProgressUpdate & { queuedAt: string }

const readQueue = () => kv.get<Pending[]>(QUEUE_KEY, [])
const writeQueue = (q: Pending[]) => kv.set(QUEUE_KEY, q.slice(-200))

export function pendingCount(): number {
  return new Set(readQueue().map((p) => p.holdingId)).size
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
  const q = readQueue()
  if (!q.length) return
  const latest = new Map<string, Pending>()
  for (const p of q) latest.set(p.holdingId, p)
  const left: Pending[] = []
  for (const p of latest.values()) {
    try {
      await client.saveProgress({ holdingId: p.holdingId, fraction: p.fraction, positionSec: p.positionSec, locator: p.locator, finished: p.finished, device: p.device, at: p.at ?? p.queuedAt })
    } catch {
      left.push(p)
    }
  }
  writeQueue(left)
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
    } catch {
      writeQueue([...readQueue(), { ...update, queuedAt: new Date().toISOString() }])
    }
  }

  return {
    update(u) {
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
