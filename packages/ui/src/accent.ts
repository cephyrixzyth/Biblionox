import { color, type Theme } from './color.js'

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
