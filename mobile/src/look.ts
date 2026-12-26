import { color, contrast, readableAccent, type Theme } from '@biblionox/ui'
import { useSyncExternalStore } from 'react'
import { Appearance } from 'react-native'
import { kv } from './storage'

/** How the app looks on this phone. Kept on the phone, as the web app keeps its own per browser. */
export interface Look {
  /** "system" is Daylight or Night study, as the phone is set. */
  theme: 'system' | Theme
  accent: string | null
  /** Titles under the covers on Home. A book without a cover picture shows its initials either way. */
  titles: boolean
}
export const USUAL: Look = { theme: 'system', accent: null, titles: true }
export const THEMES = Object.keys(color) as Theme[]
/** Accents to pick from, by the name of a colour. */
export const ACCENTS = { violet: '#7a6ff0', blue: '#2f7de1', teal: '#17918a', green: '#2e9e55', gold: '#c99a2e', orange: '#e0702f', red: '#d1433f', pink: '#d2558f' } as const

export type Palette = { [K in keyof typeof color.light]: string }

const KEY = 'look'
const listeners = new Set<() => void>()

function clean(raw: Partial<Look> | null): Look {
  return {
    theme: raw?.theme && raw.theme in color ? raw.theme : 'system',
    accent: typeof raw?.accent === 'string' && /^#[0-9a-f]{6}$/i.test(raw.accent) ? raw.accent : null,
    titles: raw?.titles !== false
  }
}
let now = clean(kv.get<Partial<Look> | null>(KEY, null))
const palettes = new Map<string, Palette>()

export const isLight = (p: Pick<Palette, 'bg'>) => contrast(p.bg, '#000000') > contrast(p.bg, '#ffffff')

/** The keyboard, menus and question boxes are the phone's own; this makes them match the theme. */
function matchSystem() {
  Appearance.setColorScheme(now.theme === 'system' ? 'unspecified' : isLight(color[now.theme]) ? 'light' : 'dark')
}
if (now.theme !== 'system') matchSystem()

export function setLook(patch: Partial<Look>) {
  const before = now.theme
  now = clean({ ...now, ...patch })
  kv.set(KEY, now)
  if (now.theme !== before) matchSystem()
  listeners.forEach((l) => l())
}

export function useLook(): Look {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => now
  )
}

/** The colours of a look. The same object for the same look, so screens don't redraw for nothing. */
export function paletteOf(look: Look, dark: boolean): Palette {
  const theme = look.theme === 'system' ? (dark ? 'dark' : 'light') : look.theme
  const key = `${theme} ${look.accent}`
  let palette = palettes.get(key)
  if (!palette) {
    palette = color[theme]
    if (look.accent) {
      const { accent, ink } = readableAccent(look.accent, theme)
      palette = { ...palette, accent, accentText: ink }
    }
    palettes.set(key, palette)
  }
  return palette
}
