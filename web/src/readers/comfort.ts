/** The sums behind turning pages by itself, controllers, break reminders and page filters. */

export const TURN_SECONDS = { min: 5, max: 300 }

/** Whether a page has been in view long enough to turn. Times in milliseconds; `held` is time it was paused. */
export const turnDue = (o: { since: number; now: number; seconds: number; held: number }) => o.now - o.since - o.held >= o.seconds * 1000

/** Buttons by their place on a standard controller: A, right shoulders and right arrow go on; B, left ones go back. */
const NEXT_BUTTONS = [0, 5, 7, 15]
const PREV_BUTTONS = [1, 4, 6, 14]

/** What newly pressed buttons ask for. `before` is what was already down, so holding one turns a single page. */
export function padTurn(pad: { buttons: readonly { pressed: boolean }[] }, before: ReadonlySet<number>): { turn: 'next' | 'prev' | null; down: Set<number> } {
  const down = new Set(pad.buttons.flatMap((b, i) => (b.pressed ? [i] : [])))
  const fresh = (list: number[]) => list.some((i) => down.has(i) && !before.has(i))
  return { turn: fresh(NEXT_BUTTONS) ? 'next' : fresh(PREV_BUTTONS) ? 'prev' : null, down }
}

export const breakDue = (readMs: number, everyMinutes: number) => everyMinutes > 0 && readMs >= everyMinutes * 60_000

export const PAGE_TINTS = ['none', 'sepia', 'grey', 'night'] as const
export type PageTint = (typeof PAGE_TINTS)[number]
export interface PageFilter {
  tint: PageTint
  /** Percent, where 100 changes nothing. */
  brightness: number
  contrast: number
}

const TINT_CSS: Record<PageTint, string> = { none: '', sepia: 'sepia(0.55)', grey: 'grayscale(1)', night: 'invert(1) hue-rotate(180deg)' }
const percent = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(150, Math.max(50, v)) : 100)

/** Only known and sensible values, so an old or odd saved one never hides the page. */
export function cleanFilter(input: unknown): PageFilter {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  return { tint: (PAGE_TINTS as readonly unknown[]).includes(raw.tint) ? (raw.tint as PageTint) : 'none', brightness: percent(raw.brightness), contrast: percent(raw.contrast) }
}

export const filterCss = (f: PageFilter) =>
  [TINT_CSS[f.tint], f.brightness !== 100 && `brightness(${f.brightness}%)`, f.contrast !== 100 && `contrast(${f.contrast}%)`].filter(Boolean).join(' ')
