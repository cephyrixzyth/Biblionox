export { contrast, readableAccent } from './accent.js'
export { color, type Theme } from './color.js'

export const font = {
  reading: "'Literata', 'Iowan Old Style', 'Baskerville', 'Georgia', serif",
  ui: "'IBM Plex Sans', system-ui, sans-serif",
  mono: "'IBM Plex Mono', ui-monospace, monospace"
} as const

export const typeScale = { xs: 12, sm: 14, md: 16, lg: 18, xl: 22, '2xl': 28, '3xl': 36 } as const
export const space = { 0: 0, 1: 4, 2: 8, 3: 12, 4: 16, 5: 24, 6: 32, 7: 48 } as const
export const radius = { sm: 4, md: 7, lg: 11, full: 9999 } as const
export const motion = { fast: 120, normal: 200, slow: 320, easing: 'cubic-bezier(0.2, 0, 0, 1)' } as const
