import type { BiblionoxClient } from '@biblionox/api-client'
import { getNetworkStateAsync, NetworkStateType } from 'expo-network'
import { useSyncExternalStore } from 'react'
import { removeHolding, savedBook, saveHolding } from './downloads'
import { LOCAL_KEY } from './places'
import { kv } from './storage'

export interface DownloadRules {
  /** Save books only while on Wi-Fi. */
  wifiOnly: boolean
  /** Take a saved book off the phone once it is finished. */
  removeFinished: boolean
  /** When a saved book is finished, save the next one of its series. */
  saveNext: boolean
}

const RULES_KEY = 'downloads.rules'
const PENDING_KEY = 'downloads.pending'
const NONE: DownloadRules = { wifiOnly: false, removeFinished: false, saveNext: false }

let rules: DownloadRules = { ...NONE, ...kv.get<Partial<DownloadRules>>(RULES_KEY, {}) }
const listeners = new Set<() => void>()

export const downloadRules = () => rules

export function setDownloadRules(patch: Partial<DownloadRules>) {
  rules = { ...rules, ...patch }
  kv.set(RULES_KEY, rules)
  for (const l of listeners) l()
}

export function useDownloadRules(): DownloadRules {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => rules
  )
}

/** Whether a book may be saved over the connection the phone has now. */
export async function mayDownload(): Promise<boolean> {
  if (!rules.wifiOnly) return true
  return (await getNetworkStateAsync()).type !== NetworkStateType.CELLULAR
}

/** Finished books whose rules have yet to be carried out, by holding. */
interface Pending {
  /** The next book is still to be saved. */
  next: boolean
  remove: boolean
}
const pending = () => kv.get<Record<string, Pending> | null>(PENDING_KEY, null) ?? {}

/** A book was finished: notes what the rules ask for. A book that isn't saved on the phone asks for nothing. */
export function bookDone(holdingId: string): void {
  if (!savedBook(holdingId) || (!rules.removeFinished && !rules.saveNext)) return
  kv.set(PENDING_KEY, { ...pending(), [holdingId]: { next: rules.saveNext, remove: rules.removeFinished } })
}

async function saveNext(client: BiblionoxClient, holdingId: string, format: string) {
  const { next } = await client.comicNeighbours(holdingId, undefined, format)
  if (!next || savedBook(next.holdingId)) return
  const work = await client.work(next.workId)
  const holding = work.editions.flatMap((e) => e.holdings).find((h) => h.id === next.holdingId)
  if (holding) await saveHolding(client, work, holding, format)
}

let running: Promise<void> | null = null

/**
 * Carries out what finished books left to do. Called when a book is closed, when the connection
 * changes and when the app starts, so what had no Wi-Fi or no server is tried again. The book
 * open in the player stays until it is closed, as its files are still in use.
 */
export function tidyDownloads(client: BiblionoxClient, inUse?: string | null): Promise<void> {
  return (running ??= tidy(client, inUse).finally(() => (running = null)))
}

async function tidy(client: BiblionoxClient, inUse?: string | null) {
  for (const [holdingId, asked] of Object.entries(pending())) {
    const todo = { ...asked }
    const saved = savedBook(holdingId)
    if (todo.next && saved && (await mayDownload())) {
      try {
        await saveNext(client, holdingId, saved.format)
        todo.next = false
      } catch {
        // No connection, or no room: tried again next time.
      }
    }
    if (!saved) todo.next = todo.remove = false
    // Opened again since: it is being read, not finished with.
    if (todo.remove && kv.get<{ finished?: boolean } | null>(LOCAL_KEY + holdingId, null)?.finished === false) todo.remove = false
    // The next book is found by way of this one, so this one goes last.
    if (todo.remove && !todo.next && holdingId !== inUse) {
      removeHolding(holdingId)
      todo.remove = false
    }
    const left = pending()
    if (todo.next || todo.remove) left[holdingId] = todo
    else delete left[holdingId]
    kv.set(PENDING_KEY, left)
  }
}
