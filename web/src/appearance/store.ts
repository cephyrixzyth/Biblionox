import { readableAccent, type Theme } from '@biblionox/ui'
import { useSyncExternalStore } from 'react'

/** How the app looks on this screen. Kept in the browser, since a phone and a big monitor want different things. */
export interface Appearance {
  /** A colour of the person's own in place of the theme's accent. */
  accent: string | null
  /** Pages about one book can take their accent from its cover instead. */
  accentFrom: 'theme' | 'cover'
  text: 'small' | 'normal' | 'large' | 'larger'
  density: 'compact' | 'normal' | 'roomy'
  /** "system" follows the device's reduced-motion setting. */
  motion: 'system' | 'none'
  labels: 'shown' | 'hover' | 'hidden'
}
export const CHOICES = {
  accentFrom: ['theme', 'cover'],
  text: ['small', 'normal', 'large', 'larger'],
  density: ['compact', 'normal', 'roomy'],
  motion: ['system', 'none'],
  labels: ['shown', 'hover', 'hidden']
} as const
export const USUAL: Appearance = { accent: null, accentFrom: 'theme', text: 'normal', density: 'normal', motion: 'system', labels: 'shown' }

const KEY = 'biblionox.appearance'
const HEX = /^#[0-9a-f]{6}$/i
const listeners = new Set<() => void>()

function clean(input: unknown): Appearance {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const pick = <K extends keyof typeof CHOICES>(k: K) => ((CHOICES[k] as readonly unknown[]).includes(raw[k]) ? raw[k] : USUAL[k]) as Appearance[K]
  return { accent: typeof raw.accent === 'string' && HEX.test(raw.accent) ? raw.accent : null, accentFrom: pick('accentFrom'), text: pick('text'), density: pick('density'), motion: pick('motion'), labels: pick('labels') }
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
