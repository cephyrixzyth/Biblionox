import type { BiblionoxClient, WorkDetail } from '@biblionox/api-client'
import { AndroidAutoMediaLibraryHelper, CarPlayHelper } from 'react-native-nitro-player'
import { savedBooks } from '../downloads'
import { localPosition } from '../progress'
import { kv } from '../storage'
import { audioBook, audioHoldings, type AudioBook } from './book'
import { androidAutoLibrary, carPlayRoot, type CarBook } from './car'
import { ensurePlaylist, knownBook, playBook, remember } from './controller'

const CACHE_KEY = 'car.books'

interface Cached {
  book: AudioBook
  playlistId: string
  fraction: number
  saved: boolean
}

function publish(list: Cached[]) {
  const books: CarBook[] = list.map((c) => ({ holdingId: c.book.holdingId, playlistId: c.playlistId, title: c.book.title, author: c.book.author, fraction: c.fraction, saved: c.saved }))
  if (AndroidAutoMediaLibraryHelper.isAvailable()) AndroidAutoMediaLibraryHelper.set(androidAutoLibrary(books))
  if (CarPlayHelper.isAvailable()) CarPlayHelper.set(carPlayRoot(books))
}

/** Puts the last known car screens up straight away, before the server answers (or when it can't). */
export function restoreCarScreens(client: BiblionoxClient) {
  const cached = kv.get<Cached[]>(CACHE_KEY, [])
  for (const c of cached) remember(c.book)
  if (CarPlayHelper.isAvailable()) {
    CarPlayHelper.onSelect((id) => {
      const book = knownBook(id)
      if (book) void playBook(client, book)
    })
  }
  publish(cached)
}

/** Refreshes the car screens from the server's continue list and the books saved on this device. */
export async function syncCarScreens(client: BiblionoxClient): Promise<void> {
  const works = new Map<string, WorkDetail>()
  const serverFraction = new Map<string, number>()
  for (const b of savedBooks()) works.set(b.workId, b.work)
  try {
    const { works: progressing } = await client.continueList()
    for (const w of progressing.filter((x) => x.formats.includes('audiobook')).slice(0, 12)) {
      for (const [holdingId, p] of Object.entries(w.progress ?? {})) serverFraction.set(holdingId, p.finished ? 1 : p.fraction)
      if (!works.has(w.id)) works.set(w.id, await client.work(w.id))
    }
  } catch {
    // Offline: car screens show what's saved on the device.
  }
  const saved = new Set(savedBooks().map((b) => b.holdingId))
  const list: Cached[] = []
  for (const work of works.values()) {
    for (const h of audioHoldings(work)) {
      const book = audioBook(work, h)
      if (!book.timeline.duration) continue
      const local = localPosition(h.id)
      const fraction = local ? local.fraction : (serverFraction.get(h.id) ?? 0)
      list.push({ book, playlistId: await ensurePlaylist(client, book), fraction, saved: saved.has(h.id) })
    }
  }
  kv.set(CACHE_KEY, list)
  publish(list)
}
