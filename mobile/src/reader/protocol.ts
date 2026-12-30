/** Messages between the app and the reader page inside the WebView. Shared by both sides. */
import { CONVERTED_DOCUMENT_FORMATS } from '@biblionox/api-client'
import type { Chinese } from '../../../web/src/readers/chinese'
import type { Annotation, AnnotationData, InkStroke, TapMap } from '@biblionox/api-client'

export type ReaderFormat = 'epub' | 'pdf' | 'comic' | 'fb2' | 'mobi'

export const PAGE_FONTS = ['publisher', 'serif', 'sans-serif', 'OpenDyslexic'] as const
export type PageFont = (typeof PAGE_FONTS)[number]

export const CHINESE = ['book', 'simplified', 'traditional', 'taiwan', 'hongkong'] as const satisfies readonly Chinese[]

export interface ReaderLook {
  bg: string
  text: string
  accent: string
  /** Percent of the book's own size. */
  fontSize: number
  flow: 'paginated' | 'scrolled'
  font?: PageFont
  /** The characters a Chinese book is shown in. */
  chinese?: Chinese
  /** Comics: read right to left. */
  rtl: boolean
  /** Comics: one panel at a time, enlarged. */
  panels: boolean
  /** What a tap on each part of the page does. */
  taps?: TapMap
}

/** The tools the phone offers on a PDF. Words are highlighted by selecting them, as in other books. */
export type PhoneMarkTool = 'none' | 'note' | 'pen' | 'marker' | 'eraser'

export interface TocEntry {
  label: string
  href: string
  depth: number
}

/** App → reader. A book arrives as base64 chunks, then "open". */
export type ToReader =
  | { type: 'chunk'; data: string }
  | { type: 'open'; format: ReaderFormat; name: string; locator: string | null; fraction: number; look: ReaderLook; highlights: string[]; marks?: Annotation[] }
  | { type: 'look'; look: ReaderLook }
  | { type: 'goto'; target: string }
  | { type: 'turn'; dir: 'next' | 'prev' }
  | { type: 'highlights'; locators: string[] }
  | { type: 'highlightSelection' }
  /** PDFs: the highlights and pinned notes to show, after one was added, changed or removed. Drawings stay as the page has them. */
  | { type: 'marks'; marks: Annotation[] }
  /** PDFs: the tool in hand. "none" goes back to reading. */
  | { type: 'markTool'; tool: PhoneMarkTool; color: string; width: number; fingerDraws: boolean }
  | { type: 'markStep'; dir: 'undo' | 'redo' }
  /** Read aloud controls. "toggle" starts it at the selection or the top of the page. */
  | { type: 'aloud'; do: 'toggle' | 'next' | 'prev' | 'stop' }
  /** The phone finished a sentence the page asked for, or couldn't speak it. */
  | { type: 'said'; id: number; error?: string }

/** Reader → app. */
export type FromReader =
  | { type: 'ready' }
  | { type: 'opened'; toc: TocEntry[]; pages: number | null }
  /** section: for a reflowable book, the open section's id and how far into it (0 to 1) the reader is; the recap goes by it. */
  | { type: 'relocate'; fraction: number; locator: string; label: string | null; page: number | null; pages: number | null; section?: { href: string; within: number } }
  | { type: 'selection'; text: string | null }
  /** data: for a PDF, where the highlight sits on the page. */
  | { type: 'highlighted'; locator: string; text: string; data?: AnnotationData }
  /** PDFs: the drawing on a page. changed is false when the page was only turned to. */
  | { type: 'ink'; page: number; size: [number, number]; strokes: InkStroke[]; canUndo: boolean; canRedo: boolean; changed: boolean }
  /** PDFs: the note tool was tapped at this spot. */
  | { type: 'markPoint'; page: number; size: [number, number]; at: [number, number] }
  /** PDFs: a highlight or a pinned note was tapped. */
  | { type: 'markTap'; id: string }
  /** PDFs: a stylus touched the page, so fingers stop drawing. */
  | { type: 'stylus' }
  /** The page was tapped where the controls are shown or put away. */
  | { type: 'tap' }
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
  // Documents come as an EPUB the server makes.
  if (CONVERTED_DOCUMENT_FORMATS.includes(f)) return 'epub'
  if (f === 'fb2' || f === 'fbz') return 'fb2'
  if (f === 'mobi' || f === 'azw3' || f === 'azw') return 'mobi'
  return null
}

// The same choices as the web reader offers (web/src/readers/pdf-marks.ts).
export const MARK_COLORS = ['#f5c542', '#4caf50', '#1d6fd8', '#e0559a', '#d33a2c', '#1f1f1f'] as const
/** Line widths in PDF points for the thin, medium and thick sizes. */
export const PEN_WIDTHS = [1, 2, 4] as const
export const MARKER_WIDTHS = [8, 14, 20] as const
/** Each page of a copy has one drawing; saving under this key replaces it. */
export const inkKey = (holdingId: string, page: number) => `ink:${holdingId}:${page}`
