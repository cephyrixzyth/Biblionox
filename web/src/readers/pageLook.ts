import { WORD_STARTS_CSS } from './wordStarts'

/**
 * How the pages of an ebook look: one setting for every book, and whatever differs for a single
 * book on top of it. Kept with the reader preferences, so it follows a person between devices.
 */
export const PAGE_THEMES = ['app', 'paper', 'sepia', 'grey', 'night', 'black'] as const
export type PageTheme = (typeof PAGE_THEMES)[number]
export const PAGE_MARGINS = ['narrow', 'normal', 'wide'] as const
export type PageMargins = (typeof PAGE_MARGINS)[number]

export interface PageLook {
  theme: PageTheme
  margins: PageMargins
  justify: boolean
  hyphenate: boolean
  /** The most columns side by side; a narrow screen shows one either way. */
  columns: 1 | 2
  /** The first letters of each word stand out. */
  starts: boolean
}

export const DEFAULT_LOOK: PageLook = { theme: 'app', margins: 'normal', justify: false, hyphenate: false, columns: 2, starts: false }

/** Colours of the book page itself, so they stay the same whatever the app's theme is. */
export const PAGE_COLOURS: Record<Exclude<PageTheme, 'app'>, { bg: string; text: string; accent: string; scheme: 'light' | 'dark' }> = {
  paper: { bg: '#fbf7ee', text: '#2b2620', accent: '#7a3b12', scheme: 'light' },
  sepia: { bg: '#f1e4c9', text: '#46362a', accent: '#7c3a10', scheme: 'light' },
  grey: { bg: '#d8d8d5', text: '#222222', accent: '#1c468a', scheme: 'light' },
  night: { bg: '#1c1f26', text: '#c9cdd6', accent: '#9bbcf5', scheme: 'dark' },
  black: { bg: '#000000', text: '#bdbdbd', accent: '#8fb4f2', scheme: 'dark' }
}

/** What the page renderer is told for each margin width. */
export const MARGIN_LAYOUT: Record<PageMargins, { gap: string; margin: string; inline: string }> = {
  narrow: { gap: '3%', margin: '24px', inline: '860px' },
  normal: { gap: '6%', margin: '48px', inline: '720px' },
  wide: { gap: '12%', margin: '64px', inline: '580px' }
}

/** Books with their own look that are remembered; past this the longest untouched one is dropped. */
export const MAX_BOOK_LOOKS = 150

/** Keeps only the settings that are known and valid, so an old or odd saved value changes nothing. */
export function cleanLook(input: unknown): Partial<PageLook> {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const out: Partial<PageLook> = {}
  if ((PAGE_THEMES as readonly unknown[]).includes(raw.theme)) out.theme = raw.theme as PageTheme
  if ((PAGE_MARGINS as readonly unknown[]).includes(raw.margins)) out.margins = raw.margins as PageMargins
  if (typeof raw.justify === 'boolean') out.justify = raw.justify
  if (typeof raw.hyphenate === 'boolean') out.hyphenate = raw.hyphenate
  if (typeof raw.starts === 'boolean') out.starts = raw.starts
  if (raw.columns === 1 || raw.columns === 2) out.columns = raw.columns
  return out
}

export interface LookPrefs {
  page: Partial<PageLook>
  pageBooks: Record<string, Partial<PageLook>>
}

export function lookFor(prefs: LookPrefs, workId: string): PageLook {
  return { ...DEFAULT_LOOK, ...cleanLook(prefs.page), ...cleanLook(prefs.pageBooks?.[workId]) }
}

/** The per-book settings with one book's changed; null takes its own settings away. */
export function withBookLook(books: LookPrefs['pageBooks'], workId: string, look: Partial<PageLook> | null): LookPrefs['pageBooks'] {
  const rest = Object.entries(books).filter(([id]) => id !== workId)
  if (look) rest.push([workId, look])
  return Object.fromEntries(rest.slice(-MAX_BOOK_LOOKS))
}

/** The rules added to each book page for these settings. */
export function lookCss(look: PageLook): string {
  const rules: string[] = []
  const text = 'p, li, blockquote, dd'
  if (look.justify) rules.push(`${text} { text-align: justify !important; }`)
  if (look.hyphenate) rules.push(`${text} { -webkit-hyphens: auto !important; hyphens: auto !important; }`)
  if (look.starts) rules.push(WORD_STARTS_CSS)
  if (look.theme !== 'app') {
    // A book that colours its own text would vanish on a page of another colour.
    rules.push(`html { color-scheme: ${PAGE_COLOURS[look.theme].scheme}; }`)
    rules.push('body * { color: inherit !important; background-color: transparent !important; }')
  }
  return rules.join('\n')
}
