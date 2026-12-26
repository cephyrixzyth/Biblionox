import { color, type Theme } from '@biblionox/ui'
import { describe, expect, it } from 'vitest'
import { contrast, readableAccent } from '../src/appearance/store'
import { cleanLayout, layoutFile, mergeOrder, place, readLayoutFile } from '../src/panels/layout'

describe('layouts', () => {
  it('puts a panel an update added beside the one it usually follows', () => {
    expect(mergeOrder(['c', 'a'], ['a', 'b', 'c', 'd'])).toEqual(['c', 'd', 'a', 'b'])
    expect(mergeOrder([], ['a', 'b'])).toEqual(['a', 'b'])
    // Kept for the pages that have it.
    expect(mergeOrder(['gone', 'a'], ['a'])).toEqual(['gone', 'a'])
  })

  it('moves a panel before or after another', () => {
    expect(place(['a', 'b', 'c'], 'a', 'c', true)).toEqual(['b', 'c', 'a'])
    expect(place(['a', 'b', 'c'], 'c', 'a', false)).toEqual(['c', 'a', 'b'])
    expect(place(['a', 'b'], 'a', 'missing', true)).toEqual(['a', 'b'])
  })

  it('leaves out what is not a layout', () => {
    expect(cleanLayout({ order: ['a', 3, 'a'], hidden: 'x', width: { a: 3, b: 5 } })).toEqual({ order: ['a'], hidden: [], folded: [], width: { a: 3 } })
    expect(cleanLayout(null)).toEqual({ order: [], hidden: [], folded: [], width: {} })
  })

  it('reads back its own file, and refuses others', () => {
    const layout = { order: ['b', 'a'], hidden: ['a'], folded: ['b'], width: { b: 3 as const } }
    const text = layoutFile('home', 'Mine', layout)
    expect(readLayoutFile(text, 'home')).toEqual({ name: 'Mine', layout })
    expect(readLayoutFile(text, 'book')).toBe('other-screen')
    expect(readLayoutFile(text.slice(0, 40), 'home')).toBe('damaged')
    expect(readLayoutFile('null', 'home')).toBe('damaged')
    expect(readLayoutFile('{"kind":"something"}', 'home')).toBe('damaged')
  })
})

describe('an accent of your own', () => {
  it.each(Object.keys(color) as Theme[])('can be read in %s, whatever is picked', (theme) => {
    for (const hex of ['#000000', '#ffffff', '#ffff00', '#0000ff', '#ff0000', '#808080', '#00ff88']) {
      const { accent, ink } = readableAccent(hex, theme)
      expect(contrast(accent, color[theme].bg), `${hex} on the page`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(accent, color[theme].surface), `${hex} on a panel`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(ink, accent), `words on ${hex}`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('keeps a colour that is fine as it is', () => {
    expect(readableAccent('#9C95F0', 'dark')).toEqual({ accent: '#9c95f0', ink: '#000000', changed: false })
  })
})
