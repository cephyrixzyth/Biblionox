import { href } from '../router'
import { readerPrefs } from './prefs'

const KEY = 'biblionox.last-book'

/** Remembers, in this browser, the book a person has open. */
export function noteLastBook(userId: string, workId: string, holdingId: string) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ userId, workId, holdingId }))
  } catch {
    // Storage can be full or blocked; the app then opens on Home.
  }
}

/** The address of the last book read here, when this person wants the app to open there. */
export function lastBookLink(userId: string): string | null {
  if (!readerPrefs().openLast) return null
  try {
    const last = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { userId?: string; workId?: string; holdingId?: string } | null
    return last?.userId === userId && last.workId && last.holdingId ? href.read(last.workId, last.holdingId) : null
  } catch {
    return null
  }
}
