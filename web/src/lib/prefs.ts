import { isTime } from './evening'
import { cleanTaps, type BiblionoxClient, type MarkStyleName, type TapMap } from '@biblionox/api-client'
import { useSyncExternalStore } from 'react'
import { RATING_SCALES, type RatingScale } from '../journal/ratingScale'
import { stopLayouts, syncLayouts } from '../panels/store'
import { cleanFilter, TURN_SECONDS, type PageFilter } from '../readers/comfort'
import type { LookPrefs } from '../readers/pageLook'

/** Things a person does in the readers that can have keys. */
export const READER_ACTIONS = ['next', 'prev', 'contents', 'search', 'highlight', 'define', 'translate', 'readAloud', 'ruler', 'rulerUp', 'rulerDown', 'fullscreen', 'settings', 'back'] as const
export type ReaderAction = (typeof READER_ACTIONS)[number]

export const DEFAULT_KEYS: Record<ReaderAction, string[]> = {
  next: ['ArrowRight', 'PageDown', ' '],
  prev: ['ArrowLeft', 'PageUp', 'Shift+ '],
  contents: ['t'],
  search: ['/'],
  highlight: ['h'],
  define: ['d'],
  translate: ['l'],
  readAloud: ['r'],
  ruler: ['u'],
  rulerUp: ['ArrowUp'],
  rulerDown: ['ArrowDown'],
  fullscreen: ['f'],
  settings: ['s'],
  back: ['Escape']
}

export interface ReaderPrefs extends LookPrefs {
  keys: Record<ReaderAction, string[]>
  /** Black on white, no motion, paged; for e-paper screens. */
  eink: boolean
  /** On e-ink, flash the screen black then white every this many page turns to clear ghosting; 0 is never. */
  einkRefreshEvery: number
  ruler: { on: boolean; lines: number; dim: number }
  readAloud: { engine: 'device' | 'server'; voice: string | null; rate: number }
  /** Language to translate into; null is the interface language. */
  translateTo: string | null
  /** Comics closed within a few pages of the end count as finished. */
  comicNearEnd: boolean
  /** PDF pages fill the screen without the plain margins around them. */
  pdfTrim: boolean
  /** How large the covers in the library grid are. */
  coverSize: 's' | 'm' | 'l'
  /** Covers are blurred until pointed at. */
  blurCovers: boolean
  /** How fast one-word-at-a-time reading goes. */
  speedWpm: number
  /** Background sounds while reading, 0 to 1. */
  soundVolume: number
  /** How long a page stays before it turns by itself. */
  turnSeconds: number
  /** Minutes of reading before a break is suggested; 0 is never. */
  breakEvery: number
  /** Colour, brightness and contrast of PDF and comic pages. */
  pageFilter: PageFilter
  /** How ratings are shown and given. They are kept in stars. */
  ratingScale: RatingScale
  /** The colour and style the next highlight in an ebook gets. */
  mark: { color: string; style: MarkStyleName }
  /** Show the passages others on this server marked. */
  othersMarks: boolean
  /** What a tap on each part of an ebook or comic page does; null leaves turning to the sides of the window. */
  taps: TapMap | null
  /** The time of day in the reader's bar. */
  clock: boolean
  /** The screen stays on while a book is open. */
  keepAwake: boolean
  /** A warm tint over the page, in percent; with `evening`, only in those hours. */
  warmth: { level: number; evening: boolean; from: string; to: string }
  /** The app opens at the last book read in this browser. */
  openLast: boolean
  /** Closing a book sums up the sitting. */
  sittingNote: boolean
  /** The sleep timer starts by itself when something plays in these hours. */
  bedtime: { on: boolean; from: string; to: string; minutes: number }
}

/** The strongest warm tint, in percent: any more and the words are hard to see. */
export const WARMEST = 70

export const DEFAULT_PREFS: ReaderPrefs = {
  keys: DEFAULT_KEYS,
  eink: false,
  einkRefreshEvery: 0,
  ruler: { on: false, lines: 2, dim: 0.45 },
  readAloud: { engine: 'device', voice: null, rate: 1 },
  translateTo: null,
  page: {},
  pageBooks: {},
  comicNearEnd: true,
  pdfTrim: false,
  coverSize: 'm',
  blurCovers: false,
  speedWpm: 300,
  soundVolume: 0.4,
  turnSeconds: 30,
  breakEvery: 0,
  pageFilter: cleanFilter(null),
  ratingScale: 'stars',
  mark: { color: '#f5c542', style: 'highlight' },
  othersMarks: false,
  taps: null,
  clock: false,
  keepAwake: false,
  warmth: { level: 0, evening: false, from: '20:00', to: '07:00' },
  openLast: false,
  sittingNote: true,
  bedtime: { on: false, from: '21:00', to: '06:00', minutes: 30 }
}

const KEY = 'biblionox.reader'
let prefs: ReaderPrefs = load()
const listeners = new Set<() => void>()
let client: BiblionoxClient | null = null
/** What was changed while the saved settings were still being fetched; those changes are newer. */
let early: Partial<ReaderPrefs> | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null

function merge(saved: Partial<ReaderPrefs> | null | undefined): ReaderPrefs {
  const s = saved ?? {}
  return {
    ...DEFAULT_PREFS,
    ...s,
    keys: { ...DEFAULT_KEYS, ...(s.keys ?? {}) },
    ruler: { ...DEFAULT_PREFS.ruler, ...(s.ruler ?? {}) },
    readAloud: { ...DEFAULT_PREFS.readAloud, ...(s.readAloud ?? {}) },
    page: { ...(s.page ?? {}) },
    pageBooks: { ...(s.pageBooks ?? {}) },
    turnSeconds: Math.min(TURN_SECONDS.max, Math.max(TURN_SECONDS.min, Number(s.turnSeconds) || DEFAULT_PREFS.turnSeconds)),
    pageFilter: cleanFilter(s.pageFilter),
    ratingScale: RATING_SCALES.includes(s.ratingScale as RatingScale) ? s.ratingScale! : 'stars',
    mark: { ...DEFAULT_PREFS.mark, ...(s.mark ?? {}) },
    taps: cleanTaps(s.taps),
    warmth: {
      level: Math.min(WARMEST, Math.max(0, Number(s.warmth?.level) || 0)),
      evening: s.warmth?.evening === true,
      from: isTime(s.warmth?.from) ? s.warmth.from : DEFAULT_PREFS.warmth.from,
      to: isTime(s.warmth?.to) ? s.warmth.to : DEFAULT_PREFS.warmth.to
    },
    bedtime: {
      on: s.bedtime?.on === true,
      from: isTime(s.bedtime?.from) ? s.bedtime.from : DEFAULT_PREFS.bedtime.from,
      to: isTime(s.bedtime?.to) ? s.bedtime.to : DEFAULT_PREFS.bedtime.to,
      minutes: Math.min(180, Math.max(5, Number(s.bedtime?.minutes) || DEFAULT_PREFS.bedtime.minutes))
    }
  }
}

function load(): ReaderPrefs {
  try {
    return merge(JSON.parse(localStorage.getItem(KEY) ?? 'null'))
  } catch {
    return DEFAULT_PREFS
  }
}

export const readerPrefs = () => prefs

export function setReaderPrefs(patch: Partial<ReaderPrefs>) {
  prefs = merge({ ...prefs, ...patch })
  if (early) Object.assign(early, patch)
  localStorage.setItem(KEY, JSON.stringify(prefs))
  applyEink()
  listeners.forEach((l) => l())
  // Saved to the server a moment later, so a slider doesn't send a request per step.
  if (client) {
    if (saveTimer) clearTimeout(saveTimer)
    const c = client
    saveTimer = setTimeout(() => void c.savePreferences({ reader: prefs as unknown as Record<string, unknown> }).catch(() => undefined), 800)
  }
}

export function useReaderPrefs(): ReaderPrefs {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => prefs
  )
}

/** After signing in: the server's copy wins, so settings follow the person between devices. */
export async function syncPrefs(c: BiblionoxClient): Promise<{ locale: string | null; tour: Record<string, number> | null | undefined }> {
  client = c
  const changed: Partial<ReaderPrefs> = (early = {})
  const server = await c.preferences().finally(() => {
    if (early === changed) early = null
  })
  syncLayouts(c, server.layouts)
  if (server.reader && Object.keys(server.reader).length) {
    prefs = merge({ ...(server.reader as Partial<ReaderPrefs>), ...changed })
    localStorage.setItem(KEY, JSON.stringify(prefs))
    applyEink()
    listeners.forEach((l) => l())
  }
  return { locale: server.locale, tour: server.tour }
}

export function stopSync() {
  stopLayouts()
  client = null
}

/** What applies to the whole app: e-ink mode (no animation, pure black on white) and blurred covers. */
export function applyEink(root: HTMLElement = document.documentElement) {
  root.classList.toggle('eink', prefs.eink)
  root.classList.toggle('blur-covers', prefs.blurCovers)
}

/** "Shift+ArrowRight", "Control+k", " ": how a key press is written in the key settings. */
export function comboOf(e: KeyboardEvent): string {
  const mods = [e.ctrlKey && 'Control', e.altKey && 'Alt', e.metaKey && 'Meta', e.shiftKey && e.key.length > 1 && 'Shift', e.shiftKey && e.key === ' ' && 'Shift'].filter(Boolean)
  const key = e.key.length === 1 && e.key !== ' ' ? e.key.toLowerCase() : e.key
  return [...new Set(mods), key].join('+')
}

/** The reader action a key press is bound to, if any. */
export function actionFor(e: KeyboardEvent, keys: Record<ReaderAction, string[]>): ReaderAction | null {
  const combo = comboOf(e)
  for (const a of READER_ACTIONS) if (keys[a]?.includes(combo)) return a
  return null
}

/** Shown on the key settings: "Space", "Shift + →". */
export function keyLabel(combo: string): string {
  const names: Record<string, string> = { ' ': 'Space', ArrowRight: '→', ArrowLeft: '←', ArrowUp: '↑', ArrowDown: '↓', Escape: 'Esc' }
  return combo
    .split('+')
    .map((p) => names[p] ?? (p.length === 1 ? p.toUpperCase() : p))
    .join(' + ')
}
