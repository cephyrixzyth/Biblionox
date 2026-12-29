import { CHINESE, type Chinese } from './chinese'
import { CLEAN_UP_CSS, MAX_CLEAN_UP } from './cleanUp'
import { HARD_LEVELS, HARD_WORDS_CSS, type HardLevel } from './hardWords'
import { WORD_STARTS_CSS } from './wordStarts'

/**
 * How the pages of an ebook look: one setting for every book, and whatever differs for a single
 * book on top of it. Kept with the reader preferences, so it follows a person between devices.
 */
export const PAGE_THEMES = ['app', 'paper', 'sepia', 'grey', 'night', 'black', 'own'] as const
export type PageTheme = (typeof PAGE_THEMES)[number]
export const PAGE_MARGINS = ['narrow', 'normal', 'wide'] as const
export type PageMargins = (typeof PAGE_MARGINS)[number]

export const PAGE_TEXTURES = ['none', 'paper', 'linen'] as const
export type PageTexture = (typeof PAGE_TEXTURES)[number]

/** How one page gives way to the next. */
export const PAGE_TURNS = ['none', 'slide', 'fade'] as const
export type PageTurn = (typeof PAGE_TURNS)[number]

/** Which way the lines run: as the book says, or always across or always down the page. */
export const WRITING = ['book', 'across', 'down'] as const
export type Writing = (typeof WRITING)[number]

export interface PageLook {
  turn: PageTurn
  writing: Writing
  /** The small readings above Japanese and Chinese words. */
  readings: boolean
  /** The characters a Chinese book is shown in. */
  chinese: Chinese
  /** A faint grain behind the words. */
  texture: PageTexture
  theme: PageTheme
  margins: PageMargins
  justify: boolean
  hyphenate: boolean
  /** The most columns side by side; a narrow screen shows one either way. */
  columns: 1 | 2
  /** The first letters of each word stand out. */
  starts: boolean
  /** Point out hard words: none, only the rarest, some, or many. */
  hard: HardLevel
  /** Paragraphs with any of these words are not shown; one to a line. */
  hide: string
  /** Colours of the "own" page theme. */
  ownBg: string
  ownText: string
  /** Extra space between letters and between words, in ems; 0 leaves the book's own. */
  letters: number
  words: number
  /** Space after a paragraph in ems; null leaves the book's own. */
  paragraphs: number | null
}

export const DEFAULT_LOOK: PageLook = { turn: 'none', writing: 'book', readings: true, chinese: 'book', texture: 'none', theme: 'app', margins: 'normal', justify: false, hyphenate: false, columns: 2, starts: false, hard: 0, hide: '', ownBg: '#fdf6e3', ownText: '#303030', letters: 0, words: 0, paragraphs: null }

/** Colours of the book page itself, so they stay the same whatever the app's theme is. */
export const PAGE_COLOURS: Record<Exclude<PageTheme, 'app' | 'own'>, { bg: string; text: string; accent: string; scheme: 'light' | 'dark' }> = {
  paper: { bg: '#fbf7ee', text: '#2b2620', accent: '#7a3b12', scheme: 'light' },
  sepia: { bg: '#f1e4c9', text: '#46362a', accent: '#7c3a10', scheme: 'light' },
  grey: { bg: '#d8d8d5', text: '#222222', accent: '#1c468a', scheme: 'light' },
  night: { bg: '#1c1f26', text: '#c9cdd6', accent: '#9bbcf5', scheme: 'dark' },
  black: { bg: '#000000', text: '#bdbdbd', accent: '#8fb4f2', scheme: 'dark' }
}

const HEX = /^#[0-9a-f]{6}$/i
function light(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** Whether text in one colour can be read comfortably on the other. */
export function readable(bg: string, text: string): boolean {
  const [a, b] = [light(bg), light(text)].sort((x, y) => y - x)
  return (a + 0.05) / (b + 0.05) >= 4.5
}

/** The colours of a page theme, the person's own included. */
export function pageColours(look: Pick<PageLook, 'theme' | 'ownBg' | 'ownText'> & { theme: Exclude<PageTheme, 'app'> }): { bg: string; text: string; accent: string; scheme: 'light' | 'dark' } {
  if (look.theme !== 'own') return PAGE_COLOURS[look.theme]
  // Links take the text colour, the only one known to be readable; they stay underlined.
  return { bg: look.ownBg, text: look.ownText, accent: look.ownText, scheme: light(look.ownBg) < light(look.ownText) ? 'dark' : 'light' }
}

/** The most each kind of spacing goes to, in ems. */
export const SPACING = { letters: 0.3, words: 1, paragraphs: 3 } as const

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
  if ((PAGE_TEXTURES as readonly unknown[]).includes(raw.texture)) out.texture = raw.texture as PageTexture
  if ((PAGE_MARGINS as readonly unknown[]).includes(raw.margins)) out.margins = raw.margins as PageMargins
  if ((PAGE_TURNS as readonly unknown[]).includes(raw.turn)) out.turn = raw.turn as PageTurn
  if ((WRITING as readonly unknown[]).includes(raw.writing)) out.writing = raw.writing as Writing
  if ((CHINESE as readonly unknown[]).includes(raw.chinese)) out.chinese = raw.chinese as Chinese
  if (typeof raw.readings === 'boolean') out.readings = raw.readings
  if (typeof raw.justify === 'boolean') out.justify = raw.justify
  if (typeof raw.hyphenate === 'boolean') out.hyphenate = raw.hyphenate
  if (typeof raw.starts === 'boolean') out.starts = raw.starts
  if ((HARD_LEVELS as readonly unknown[]).includes(raw.hard)) out.hard = raw.hard as HardLevel
  if (typeof raw.hide === 'string') out.hide = raw.hide.slice(0, MAX_CLEAN_UP)
  if (typeof raw.ownBg === 'string' && HEX.test(raw.ownBg)) out.ownBg = raw.ownBg
  if (typeof raw.ownText === 'string' && HEX.test(raw.ownText)) out.ownText = raw.ownText
  for (const key of ['letters', 'words', 'paragraphs'] as const) {
    const v = raw[key]
    if (typeof v === 'number' && Number.isFinite(v)) out[key] = Math.min(SPACING[key], Math.max(0, v))
  }
  if (raw.paragraphs === null) out.paragraphs = null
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

/** The grain is mid-grey and mostly clear, so it shows on light and dark pages and leaves the words alone. */
const GRAIN: Record<Exclude<PageTexture, 'none'>, string> = {
  paper: "<svg xmlns='http://www.w3.org/2000/svg' width='220' height='220'><filter id='f'><feTurbulence type='fractalNoise' baseFrequency='.7' numOctaves='4' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 .5 0 0 0 0 .45 0 0 0 0 .4 0 0 0 .32 -.04'/></filter><rect width='220' height='220' filter='url(#f)'/></svg>",
  linen: "<svg xmlns='http://www.w3.org/2000/svg' width='6' height='6'><path d='M0 .5h6M0 3.5h6' stroke='rgb(128,118,104)' stroke-opacity='.13'/><path d='M.5 0v6M3.5 0v6' stroke='rgb(128,118,104)' stroke-opacity='.09'/></svg>"
}

/** The grain as a CSS background, for the page and for the margins around it. */
export function grainImage(texture: PageTexture): string | undefined {
  return texture === 'none' ? undefined : `url("data:image/svg+xml,${encodeURIComponent(GRAIN[texture])}")`
}

/** The rules added to each book page for these settings. */
export function lookCss(look: PageLook): string {
  const rules: string[] = []
  const text = 'p, li, blockquote, dd'
  if (look.justify) rules.push(`${text} { text-align: justify !important; }`)
  if (look.hyphenate) rules.push(`${text} { -webkit-hyphens: auto !important; hyphens: auto !important; }`)
  if (look.letters) rules.push(`${text} { letter-spacing: ${look.letters}em !important; }`)
  if (look.words) rules.push(`${text} { word-spacing: ${look.words}em !important; }`)
  if (look.paragraphs !== null) rules.push(`p { margin-block: 0 ${look.paragraphs}em !important; }`)
  if (look.writing !== 'book') {
    const mode = look.writing === 'down' ? 'vertical-rl' : 'horizontal-tb'
    rules.push(`html, body { -webkit-writing-mode: ${mode} !important; writing-mode: ${mode} !important; }`)
  }
  // Left in the page, only not shown, so saved places and highlights stay where they are.
  if (!look.readings) rules.push('rt, rp { display: none !important; }')
  if (look.starts) rules.push(WORD_STARTS_CSS)
  if (look.hide) rules.push(CLEAN_UP_CSS)
  if (look.hard) rules.push(HARD_WORDS_CSS)
  if (look.texture !== 'none') {
    rules.push(`html { background-image: ${grainImage(look.texture)} !important; }`)
    rules.push('body { background: none !important; }')
  }
  if (look.theme !== 'app') {
    // A book that colours its own text would vanish on a page of another colour.
    rules.push(`html { color-scheme: ${pageColours({ ...look, theme: look.theme }).scheme}; }`)
    if (look.theme === 'own') rules.push('a:any-link { text-decoration: underline !important; }')
    rules.push('body * { color: inherit !important; background-color: transparent !important; }')
  }
  return rules.join('\n')
}
