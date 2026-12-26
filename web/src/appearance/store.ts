import { color, type Theme } from '@biblionox/ui'
import { useSyncExternalStore } from 'react'

/** How the app looks on this screen. Kept in the browser, since a phone and a big monitor want different things. */
export interface Appearance {
  /** A colour of the person's own in place of the theme's accent. */
  accent: string | null
  text: 'small' | 'normal' | 'large' | 'larger'
  density: 'compact' | 'normal' | 'roomy'
  /** "system" follows the device's reduced-motion setting. */
  motion: 'system' | 'none'
  labels: 'shown' | 'hover' | 'hidden'
}
export const CHOICES = {
  text: ['small', 'normal', 'large', 'larger'],
  density: ['compact', 'normal', 'roomy'],
  motion: ['system', 'none'],
  labels: ['shown', 'hover', 'hidden']
} as const
export const USUAL: Appearance = { accent: null, text: 'normal', density: 'normal', motion: 'system', labels: 'shown' }

const KEY = 'biblionox.appearance'
const HEX = /^#[0-9a-f]{6}$/i
const listeners = new Set<() => void>()

function clean(input: unknown): Appearance {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const pick = <K extends keyof typeof CHOICES>(k: K) => ((CHOICES[k] as readonly unknown[]).includes(raw[k]) ? raw[k] : USUAL[k]) as Appearance[K]
  return { accent: typeof raw.accent === 'string' && HEX.test(raw.accent) ? raw.accent : null, text: pick('text'), density: pick('density'), motion: pick('motion'), labels: pick('labels') }
}
function load(): Appearance {
  try {
    return clean(JSON.parse(localStorage.getItem(KEY) ?? 'null'))
  } catch {
    return USUAL
  }
}
let now = load()

export function setAppearance(patch: Partial<Appearance>) {
  now = clean({ ...now, ...patch })
  localStorage.setItem(KEY, JSON.stringify(now))
  listeners.forEach((l) => l())
}
export function useAppearance(): Appearance {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => now
  )
}

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
const channel = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)
const luminance = (hex: string) => {
  const [r, g, b] = rgb(hex).map(channel)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}
const mix = (a: string, b: string, part: number) => {
  const [x, y] = [rgb(a), rgb(b)]
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * part).toString(16).padStart(2, '0')).join('')}`
}

/** The colour itself when it can be read in this theme, or the nearest shade of it that can. */
export function readableAccent(hex: string, theme: Theme): { accent: string; ink: string; changed: boolean } {
  const c = color[theme]
  let accent = hex.toLowerCase()
  for (let i = 1; i <= 20 && Math.min(contrast(accent, c.bg), contrast(accent, c.surface)) < 4.5; i++) accent = mix(hex, c.text, i / 20)
  const ink = contrast(accent, '#000000') > contrast(accent, '#ffffff') ? '#000000' : '#ffffff'
  return { accent, ink, changed: accent !== hex.toLowerCase() }
}

/** After applyTheme, which has set the theme's own colours. */
export function applyAppearance(a: Appearance, theme: Theme, root: HTMLElement = document.documentElement) {
  if (a.accent) {
    const { accent, ink } = readableAccent(a.accent, theme)
    root.style.setProperty('--accent', accent)
    root.style.setProperty('--accent-text', ink)
  }
  root.dataset.textSize = a.text
  root.dataset.density = a.density
  root.dataset.motion = a.motion
  root.dataset.labels = a.labels
}

/** Whether things should move without a glide: the device says so, or the person does. */
export const calm = () => now.motion === 'none' || !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
