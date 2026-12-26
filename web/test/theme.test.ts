import { color } from '@biblionox/ui'
import { afterEach, describe, expect, it } from 'vitest'
import { applyTheme, THEMES } from '../src/theme'

const channel = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => channel(parseInt(hex.slice(i, i + 2), 16) / 255))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

afterEach(() => applyTheme('dark'))

describe('colour themes', () => {
  it('offers every theme there are colours for', () => {
    expect([...THEMES].sort()).toEqual(Object.keys(color).sort())
  })

  for (const theme of THEMES) {
    it(`${theme} can be read`, () => {
      const c = color[theme]
      for (const on of [c.bg, c.surface]) for (const ink of [c.text, c.muted, c.accent, c.danger]) expect(contrast(ink, on), `${ink} on ${on}`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(c.accentText, c.accent)).toBeGreaterThanOrEqual(4.5)
    })

    it(`${theme} tells the browser whether it is light or dark`, () => {
      applyTheme(theme)
      expect(document.documentElement.style.colorScheme).toBe(luminance(color[theme].bg) > 0.4 ? 'light' : 'dark')
    })
  }
})
