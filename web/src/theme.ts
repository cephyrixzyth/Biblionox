import { color, font, motion, radius, type Theme } from '@biblionox/ui'

export const THEMES: Theme[] = ['dark', 'black', 'light', 'parchment', 'green-lamp', 'tape-room', 'aurora', 'listening-room', 'claret', 'sage', 'harbour', 'rosewater']

const LIGHT: Theme[] = ['light', 'parchment', 'sage', 'harbour', 'rosewater']

/** Writes the design tokens for a theme as CSS custom properties on the root element. */
export function applyTheme(theme: Theme, root: HTMLElement = document.documentElement): void {
  const c = color[theme]
  const vars: Record<string, string> = {
    '--bg': c.bg,
    '--surface': c.surface,
    '--text': c.text,
    '--muted': c.muted,
    '--accent': c.accent,
    '--accent-text': c.accentText,
    '--danger': c.danger,
    '--font-ui': font.ui,
    '--font-reading': font.reading,
    '--font-mono': font.mono,
    '--radius-md': `${radius.md}px`,
    '--radius-lg': `${radius.lg}px`,
    '--motion-normal': `${motion.normal}ms`,
    '--easing': motion.easing
  }
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v)
  // public/first-paint.js set this before the app loaded.
  root.style.background = ''
  root.dataset.theme = theme
  // The looks pick lighter or darker materials to go with the theme.
  root.dataset.tone = LIGHT.includes(theme) ? 'light' : 'dark'
  root.style.colorScheme = root.dataset.tone
}

/** The saved choice, or else whatever the system's light/dark setting asks for. */
export function initialTheme(): Theme {
  const saved = localStorage.getItem('theme') as Theme | null
  if (saved && THEMES.includes(saved)) return saved
  return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
}
