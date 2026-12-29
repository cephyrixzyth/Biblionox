import type { Theme } from '@biblionox/ui'
import { useSyncExternalStore } from 'react'
import { during, isTime } from '../lib/evening'
import { useNow } from '../lib/useNow'
import { THEMES } from '../theme'

/** A second theme for some hours of the day. Kept in this browser, as the theme is. */
export interface NightTheme {
  on: boolean
  theme: Theme
  from: string
  to: string
}

const KEY = 'theme.night'
const listeners = new Set<() => void>()

function load(): NightTheme {
  let s: Partial<NightTheme> = {}
  try {
    s = (JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<NightTheme> | null) ?? {}
  } catch {
    // Something else wrote it; start afresh.
  }
  return { on: s.on === true, theme: THEMES.includes(s.theme as Theme) ? s.theme! : 'black', from: isTime(s.from) ? s.from : '21:00', to: isTime(s.to) ? s.to : '07:00' }
}

let now = load()
export const nightTheme = () => now

export function setNightTheme(patch: Partial<NightTheme>) {
  now = { ...now, ...patch }
  localStorage.setItem(KEY, JSON.stringify(now))
  listeners.forEach((l) => l())
}

export const useNightTheme = () =>
  useSyncExternalStore((l) => {
    listeners.add(l)
    return () => listeners.delete(l)
  }, nightTheme)

export const themeAt = (day: Theme, night: NightTheme, at: Date): Theme => (night.on && during(night.from, night.to, at) ? night.theme : day)

/** The theme to show now: the chosen one, or the night one in its hours. */
export function useThemeNow(day: Theme): Theme {
  const night = useNightTheme()
  return themeAt(day, night, useNow(night.on))
}
