/**
 * Design tokens shared by web and mobile. Values are a first pass for the
 * Biblionox identity and will be refined in the design-system work.
 */
export const color = {
  light: { bg: '#F7F4EE', surface: '#FFFFFF', text: '#1B1A22', muted: '#5D5A6B', accent: '#3E3A8C', accentText: '#FFFFFF', danger: '#B42318' },
  dark: { bg: '#12111A', surface: '#1C1B26', text: '#ECEAF4', muted: '#A19EB3', accent: '#9C95F0', accentText: '#12111A', danger: '#FF9B8F' },
  black: { bg: '#000000', surface: '#0B0B10', text: '#E6E4EE', muted: '#8E8BA0', accent: '#9C95F0', accentText: '#000000', danger: '#FF9B8F' }
} as const
export type Theme = keyof typeof color

export const font = {
  reading: "'Literata Variable', 'Literata', 'Georgia', serif",
  ui: "'IBM Plex Sans', system-ui, sans-serif",
  mono: "'JetBrains Mono', ui-monospace, monospace"
} as const

export const typeScale = { xs: 12, sm: 14, md: 16, lg: 18, xl: 22, '2xl': 28, '3xl': 36 } as const
export const space = { 0: 0, 1: 4, 2: 8, 3: 12, 4: 16, 5: 24, 6: 32, 7: 48 } as const
export const radius = { sm: 4, md: 8, lg: 14, full: 9999 } as const
export const motion = { fast: 120, normal: 200, slow: 320, easing: 'cubic-bezier(0.2, 0, 0, 1)' } as const
