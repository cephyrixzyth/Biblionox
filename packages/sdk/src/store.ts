/**
 * Types for the "store" extension point: importing books a person bought from an online store
 * into their own library, as a personal backup. A store plugin talks to the store; the server
 * keeps the account's sign-in encrypted, downloads the files, removes the copy protection where
 * the plugin hands over the keys, and files the book.
 *
 * Every call gets the account's context as its first argument. Calls that use the sign-in may
 * return `credentials`: the server then stores the new value (for example a refreshed token).
 */

/** Opaque sign-in data the plugin needs for later calls. The server keeps it encrypted. */
export type StoreCredentials = Record<string, unknown>

export interface StoreContext {
  /** Region or marketplace code the account was linked in, such as "us" or "uk". */
  region?: string
  /** Extra regions to include in library syncs, when the store keeps one library per region. */
  regions?: string[]
  credentials?: StoreCredentials
  /**
   * Endpoint overrides by name. Only the server sets this, for tests against a stand-in store;
   * plugins must use their real endpoints when it is absent.
   */
  endpoints?: Record<string, string>
}

/** One step of linking an account. The server shows it to the person and calls finish() next. */
export interface SignInStep {
  /**
   * external-url: open `url` in a browser, sign in, then paste the address of the page you end
   *   on back (finish() gets it as `pastedUrl`).
   * activation-code: open `url`, enter `code`; the server polls finish() until it is done.
   * done: linked; `credentials` and `account` are set.
   */
  kind: 'external-url' | 'activation-code' | 'done'
  url?: string
  code?: string
  /** Shown to the person under the step. */
  message?: string
  /** Seconds to wait before polling again, for activation-code. */
  pollAfter?: number
  /** Opaque state the server stores (encrypted) and hands back to finish(). */
  state?: Record<string, unknown>
  credentials?: StoreCredentials
  account?: { name?: string; region?: string }
}

export interface SignInInput {
  pastedUrl?: string
  /** True when the server is polling an activation code. */
  poll?: boolean
}

export type StoreItemKind = 'ebook' | 'audiobook' | 'podcast'

/** One title in the account's library, as the store describes it. */
export interface StoreItem {
  /** The store's id for the title (ASIN, product or revision id). Stable across syncs. */
  storeId: string
  kind: StoreItemKind
  title: string
  subtitle?: string
  authors?: string[]
  narrators?: string[]
  series?: { name: string; position?: string }[]
  publisher?: string
  language?: string
  releaseDate?: string
  isbn?: string
  asin?: string
  description?: string
  runtimeSec?: number
  purchasedAt?: string
  coverUrl?: string
  /** False when the store won't hand the file over (archived, preview, returned). */
  downloadable?: boolean
  /** Why it can't be downloaded, in plain words. */
  unavailableReason?: string
  /** Fraction listened or read, 0 to 1, when the store reports it. */
  progress?: number
  region?: string
  /** Anything the plugin needs again when downloading this title. Handed back in download(). */
  extra?: Record<string, unknown>
}

export interface LibraryPage {
  items: StoreItem[]
  /** Pass back to get the next page; absent when this was the last page. */
  cursor?: string
  credentials?: StoreCredentials
}

/**
 * How the copy protection on a downloaded file is removed. Keys belong to this account and this
 * title only; the server never logs or stores them.
 *  none: the file is not protected.
 *  aaxc: per-title key and iv, both hex.
 *  aax: the account's activation bytes, hex.
 *  kdrm: per-file content keys for an EPUB, already unwrapped for this account (base64 AES keys by
 *    path inside the zip).
 *  unsupported: the store only offers protection the server can't remove; the reason says which.
 */
export type Unlock =
  | { kind: 'none' }
  | { kind: 'aaxc'; key: string; iv: string }
  | { kind: 'aax'; activationBytes: string }
  | { kind: 'kdrm'; keys: Record<string, string> }
  | { kind: 'unsupported'; reason: string }

export interface DownloadPart {
  url: string
  /** Headers to send with the request (signed URLs usually need none). */
  headers?: Record<string, string>
  /** File extension of what arrives, such as "aaxc", "mp3" or "kepub". */
  ext: string
}

export interface DownloadPlan {
  /** Parts in reading order. Most titles have one; some audiobooks arrive as several tracks. */
  parts: DownloadPart[]
  unlock: Unlock
  /** Chapter list in milliseconds, when the store has better chapter names than the file. */
  chapters?: { title: string; startMs: number; lengthMs: number }[]
  /** Companion PDF, when the title has one. */
  companionPdf?: DownloadPart
  credentials?: StoreCredentials
}

export interface DownloadOptions {
  quality?: 'high' | 'normal'
  /** The item's `extra` from the last library sync. */
  extra?: Record<string, unknown>
  /** Region the title was found in. */
  region?: string
}

/** A failure the server should treat specially. Throw an Error whose message starts with the code. */
export const STORE_ERRORS = {
  /** The store is limiting downloads for this account; wait a day before trying again. */
  throttled: 'THROTTLED:',
  /** The sign-in no longer works; the person must link the account again. */
  signIn: 'SIGN_IN:'
} as const

export interface StoreCheck {
  name: string
  ok: boolean | null
  detail: string
}

/** Extension point "store". */
export interface Store {
  /** Regions the store offers, for the link form. */
  regions?(): Promise<{ code: string; name: string }[]>
  begin(ctx: StoreContext): Promise<SignInStep>
  finish(ctx: StoreContext, state: Record<string, unknown>, input: SignInInput): Promise<SignInStep>
  library(ctx: StoreContext, cursor?: string): Promise<LibraryPage>
  download(ctx: StoreContext, storeId: string, options: DownloadOptions): Promise<DownloadPlan>
  /** Removes this server's device registration from the store account. */
  signOut(ctx: StoreContext): Promise<void>
  /** A read-only check that the sign-in, library and download licence still work. */
  test(ctx: StoreContext): Promise<{ checks: StoreCheck[]; credentials?: StoreCredentials }>
}
