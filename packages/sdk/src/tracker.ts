/**
 * Types for the "tracker" extension point: reading trackers and highlight services a person links
 * their own account to. A tracker keeps a book's status, progress, rating and dates in step with
 * the service (one way or both ways); a highlight service receives the person's highlights.
 *
 * Every call gets the account's context as its first argument. A call may return `credentials`:
 * the server then stores the new value (for example a refreshed token).
 */
import type { SignInInput, SignInStep } from './store.js'

export type TrackerCredentials = Record<string, unknown>

export interface TrackerContext {
  /** What the person filled in on the plugin's connectionSettings form (secrets decrypted). */
  settings: Record<string, unknown>
  credentials?: TrackerCredentials
  /** Opaque state from the last sign-in step. */
  state?: Record<string, unknown>
  /**
   * Endpoint overrides by name. Only the server sets this, for tests against a stand-in service;
   * plugins must use their real endpoints when it is absent.
   */
  endpoints?: Record<string, string>
}

/** What a tracker can do, from the manifest's `tracker` field. */
export interface TrackerFeatures {
  /** Kinds of book the service tracks. Manga and comics are tracked per series, in chapters. */
  kinds: ('book' | 'audiobook' | 'comic' | 'manga')[]
  /** The service's own list can be read back, so changes made there come here too. */
  pull?: boolean
  /** Status, progress and dates can be sent. */
  push?: boolean
  /** Star ratings can be sent and read. */
  ratings?: boolean
  /** Highlights and notes can be sent (pushHighlights). */
  highlights?: boolean
  /**
   * The key this service's ids go under in a book's or series' externalIds (for example "anilist"
   * or "hardcover"), so a metadata match links the book without a search.
   */
  idKey?: string
}

export type TrackerStatus = 'want' | 'reading' | 'paused' | 'finished' | 'dnf'

/** One book's (or one series') reading state as both sides describe it. */
export interface TrackerState {
  status?: TrackerStatus
  /** Fraction read, 0 to 1. */
  progress?: number
  /** Pages read, when the page count is known. */
  pages?: number
  /** Seconds listened, for audiobooks. */
  seconds?: number
  /** Chapters read, for manga and comics tracked per series. */
  chapters?: number
  /** 0.25 to 5 in quarter stars. Services with other scales convert. */
  rating?: number
  /** ISO dates. */
  startedAt?: string
  finishedAt?: string
}

/** A title on the service that might be the book asked about. */
export interface TrackerMatch {
  remoteId: string
  title: string
  authors?: string[]
  year?: string
  url?: string
  coverUrl?: string
  /** How sure the plugin is that this is the book asked for, 0 to 1. */
  confidence?: number
}

export interface TrackerQuery {
  title: string
  author?: string
  isbn?: string
  asin?: string
  kind: 'book' | 'audiobook' | 'comic' | 'manga'
  /** For manga and comics: the series name (title then holds the same). */
  series?: string
  /** Ids this book already has on other services (anilist, mal, mangaupdates, hardcover...). */
  externalIds?: Record<string, string>
}

/** One entry of the person's list on the service. */
export interface TrackerEntry extends TrackerState {
  remoteId: string
  title: string
  authors?: string[]
  isbn?: string
  asin?: string
  kind?: TrackerQuery['kind']
  url?: string
  /** When the entry last changed on the service, ISO. */
  updatedAt?: string
}

export interface TrackerPage {
  entries: TrackerEntry[]
  cursor?: string
  credentials?: TrackerCredentials
}

export interface TrackerUpdate {
  /** The service's id for the entry when it differs from the book's id (some services keep both). */
  remoteId?: string
  url?: string
  credentials?: TrackerCredentials
}

/** A highlight or note, sent to a highlight service. */
export interface TrackerHighlight {
  /** The server's id, so the service can dedupe on a second send. */
  id: string
  text: string
  note?: string
  title: string
  author?: string
  /** Page or location number, when known. */
  location?: number
  locationType?: 'page' | 'location' | 'order' | 'time_offset'
  chapter?: string
  highlightedAt?: string
  colour?: string
}

/** Extension point "tracker". */
export interface Tracker {
  /** First sign-in step. For a token or password service this checks it and returns 'done'. */
  begin(ctx: TrackerContext, input: { redirectUri?: string }): Promise<SignInStep>
  finish(ctx: TrackerContext, input: SignInInput & { token?: string }): Promise<SignInStep>
  test(ctx: TrackerContext): Promise<{ ok: boolean; account?: string; message?: string; credentials?: TrackerCredentials }>
  search(ctx: TrackerContext, query: TrackerQuery): Promise<TrackerMatch[]>
  /** The person's list on the service, paged. Only for trackers with `pull`. */
  library(ctx: TrackerContext, cursor?: string): Promise<TrackerPage>
  /** Sends one book's state. `previous` is what was last sent, so the plugin can skip unchanged parts. */
  update(ctx: TrackerContext, remoteId: string, state: TrackerState, previous?: TrackerState): Promise<TrackerUpdate>
  /** Only for trackers with `highlights`. */
  pushHighlights(ctx: TrackerContext, highlights: TrackerHighlight[]): Promise<{ sent: number; credentials?: TrackerCredentials }>
}

/** Converts a 0-100 or 0-10 score to quarter stars, and back. */
export function toStars(score: number, scale: 10 | 100): number | undefined {
  if (!score) return undefined
  const stars = Math.round((score / scale) * 5 * 4) / 4
  return Math.min(5, Math.max(0.25, stars))
}

export function fromStars(stars: number, scale: 10 | 100): number {
  const v = (stars / 5) * scale
  return Math.round(v)
}
