import { kv } from './storage'

/** Where the phone keeps reading and listening places. Shared with progress.ts, which uses them. */
export const QUEUE_KEY = 'progress.queue'
export const EPISODE_KEY = 'progress.episodes'
export const LOCAL_KEY = 'progress.local.'
const OWNER_KEY = 'progress.owner'
const STASH_KEY = 'progress.stash.'

interface Stash {
  queue: unknown[]
  episodes: Record<string, unknown>
}

/**
 * Says whose places the phone holds, on every sign-in. The places are kept per phone, so when
 * someone else signs in they would otherwise open every book at the last person's page, and that
 * person's unsent places would be sent to the server under the new name.
 *
 * When the owner changes, the last person's unsent places are put aside under their name and come
 * back when they sign in again; the places only this phone remembered are forgotten, since the
 * server (or the pile put aside) has them. The same person signing in again changes nothing.
 */
export function claimPlaces(owner: string) {
  const before = kv.get<string | null>(OWNER_KEY, null)
  if (before === owner) return
  kv.set(OWNER_KEY, owner)
  // Places from before owners were recorded belong to whoever is signed in now.
  if (before === null) return
  const leaving: Stash = { queue: kv.get<unknown[]>(QUEUE_KEY, []), episodes: kv.get<Record<string, unknown>>(EPISODE_KEY, {}) }
  if (leaving.queue.length || Object.keys(leaving.episodes).length) kv.set(STASH_KEY + before, leaving)
  for (const key of kv.keys()) if (key.startsWith(LOCAL_KEY)) kv.remove(key)
  const mine = kv.get<Stash | null>(STASH_KEY + owner, null)
  kv.set(QUEUE_KEY, mine?.queue ?? [])
  kv.set(EPISODE_KEY, mine?.episodes ?? {})
  kv.remove(STASH_KEY + owner)
}
