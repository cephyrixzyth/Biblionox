/** Messages between the app and the reader page inside the WebView. Shared by both sides. */

export type ReaderFormat = 'epub' | 'pdf' | 'comic' | 'fb2' | 'mobi'

export interface ReaderLook {
  bg: string
  text: string
  accent: string
  /** Percent of the book's own size. */
  fontSize: number
  flow: 'paginated' | 'scrolled'
  /** Comics: read right to left. */
  rtl: boolean
}

export interface TocEntry {
  label: string
  href: string
  depth: number
}

/** App → reader. A book arrives as base64 chunks, then "open". */
export type ToReader =
  | { type: 'chunk'; data: string }
  | { type: 'open'; format: ReaderFormat; name: string; locator: string | null; fraction: number; look: ReaderLook; highlights: string[] }
  | { type: 'look'; look: ReaderLook }
  | { type: 'goto'; target: string }
  | { type: 'turn'; dir: 'next' | 'prev' }
  | { type: 'highlights'; locators: string[] }
  | { type: 'highlightSelection' }
  /** Read aloud controls. "toggle" starts it at the selection or the top of the page. */
  | { type: 'aloud'; do: 'toggle' | 'next' | 'prev' | 'stop' }
  /** The phone finished a sentence the page asked for, or couldn't speak it. */
  | { type: 'said'; id: number; error?: string }

/** Reader → app. */
export type FromReader =
  | { type: 'ready' }
  | { type: 'opened'; toc: TocEntry[]; pages: number | null }
  | { type: 'relocate'; fraction: number; locator: string; label: string | null; page: number | null; pages: number | null }
  | { type: 'selection'; text: string | null }
  | { type: 'highlighted'; locator: string; text: string }
  | { type: 'tap'; zone: 'left' | 'middle' | 'right' }
  /** Speak this sentence, then answer with "said". */
  | { type: 'say'; id: number; text: string; lang: string | null }
  /** Stop speaking at once. */
  | { type: 'hush' }
  | { type: 'aloud'; state: 'stopped' | 'playing' | 'paused'; text: string | null; error?: string }
  | { type: 'error'; message: string }

/** "page:12" → 12 (1-based); anything else → null. */
export function pageFromLocator(locator: string | null): number | null {
  const m = /^page:(\d+)$/.exec(locator ?? '')
  return m ? Number(m[1]) : null
}

/** Which reader handles a file, from its format name or MIME type. */
export function readerFormat(format: string, mime: string): ReaderFormat | null {
  const f = format.toLowerCase()
  if (f === 'epub' || mime === 'application/epub+zip') return 'epub'
  if (f === 'pdf' || mime === 'application/pdf') return 'pdf'
  if (f === 'cbz' || f === 'zip' || mime === 'application/vnd.comicbook+zip') return 'comic'
  // The server repacks these as CBZ, and the app downloads that copy (see forReading).
  if (f === 'cbr' || f === 'cb7' || f === 'cbt') return 'comic'
  if (f === 'fb2' || f === 'fbz') return 'fb2'
  if (f === 'mobi' || f === 'azw3' || f === 'azw') return 'mobi'
  return null
}
