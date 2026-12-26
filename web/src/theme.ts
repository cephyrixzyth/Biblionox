import { color, font, motion, type Theme as BaseTheme } from '@biblionox/ui'

/** The three shared with the phone apps, and the rooms only the web app has. */
export type Theme = BaseTheme | 'reading-room' | 'aurora'

type Palette = Record<keyof (typeof color)['dark'], string>

const PALETTES: Record<Theme, Palette> = {
  dark: color.dark,
  'reading-room': { bg: '#181614', surface: '#24211D', text: '#FBF4E8', muted: '#C2B8A8', accent: '#F2A65A', accentText: '#2B1705', danger: '#FFAAA1' },
  aurora: { bg: '#0A0F0D', surface: '#131B17', text: '#EDF6F0', muted: '#A3B8AB', accent: '#3FDB8A', accentText: '#062A18', danger: '#FF9B8F' },
  black: color.black,
  light: color.light
}

export const THEMES = Object.keys(PALETTES) as Theme[]

/** The two colours that tell a theme apart in the theme menu. */
export const swatch = (theme: Theme) => ({ bg: PALETTES[theme].bg, accent: PALETTES[theme].accent })

/** Writes the design tokens for a theme as CSS custom properties on the root element. */
export function applyTheme(theme: Theme, root: HTMLElement = document.documentElement): void {
  const c = PALETTES[theme]
  const vars: Record<string, string> = {
    '--bg': c.bg,
    '--surface': c.surface,
    '--text': c.text,
    '--muted': c.muted,
    '--accent': c.accent,
    '--accent-text': c.accentText,
    '--danger': c.danger,
    '--font-reading': font.reading,
    '--motion-normal': `${motion.normal}ms`,
    '--easing': motion.easing
  }
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v)
  root.dataset.theme = theme
  root.style.colorScheme = theme === 'light' ? 'light' : 'dark'
}

/** The saved choice. Without one the app starts dark, whatever the system's setting. */
export function initialTheme(): Theme {
  const saved = localStorage.getItem('theme') as Theme | null
  return saved && THEMES.includes(saved) ? saved : 'dark'
}
