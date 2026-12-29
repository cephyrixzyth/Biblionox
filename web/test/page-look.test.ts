import type { BiblionoxClient } from '@biblionox/api-client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readerPrefs, setReaderPrefs, stopSync, syncPrefs } from '../src/lib/prefs'
import { bookCss } from '../src/readers/EpubReader'
import { cleanLook, DEFAULT_LOOK, grainImage, lookCss, lookFor, MAX_BOOK_LOOKS, PAGE_COLOURS, withBookLook } from '../src/readers/pageLook'

afterEach(() => {
  stopSync()
  setReaderPrefs({ page: {}, pageBooks: {} })
  vi.useRealTimers()
})

function contrast(a: string, b: string) {
  const light = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl
  }
  const [x, y] = [light(a), light(b)].sort((m, n) => n - m)
  return (x + 0.05) / (y + 0.05)
}

describe('page look', () => {
  it('keeps every page theme readable', () => {
    for (const [name, c] of Object.entries(PAGE_COLOURS)) {
      expect(contrast(c.text, c.bg), `${name} text`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(c.accent, c.bg), `${name} links`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('drops settings it does not know', () => {
    expect(cleanLook({ theme: 'neon', margins: 'wide', justify: 'yes', columns: 7, extra: 1 })).toEqual({ margins: 'wide' })
    expect(cleanLook(null)).toEqual({})
  })

  it('puts a book on top of the settings for every book', () => {
    const prefs = { page: { theme: 'sepia' as const, justify: true }, pageBooks: { one: { theme: 'black' as const } } }
    expect(lookFor(prefs, 'one')).toEqual({ ...DEFAULT_LOOK, theme: 'black', justify: true })
    expect(lookFor(prefs, 'two')).toEqual({ ...DEFAULT_LOOK, theme: 'sepia', justify: true })
    expect(withBookLook(prefs.pageBooks, 'one', null)).toEqual({})
  })

  it('remembers only so many books', () => {
    let books = {}
    for (let i = 0; i <= MAX_BOOK_LOOKS; i++) books = withBookLook(books, `b${i}`, { columns: 1 })
    expect(Object.keys(books)).toHaveLength(MAX_BOOK_LOOKS)
    expect(books).not.toHaveProperty('b0')
  })

  it('sets which way lines run, and hides readings without taking them away', () => {
    const look = { ...DEFAULT_LOOK, ...cleanLook({ writing: 'down', readings: false, turn: 'fade' }) }
    expect(look).toMatchObject({ writing: 'down', readings: false, turn: 'fade' })
    expect(lookCss(look)).toContain('writing-mode: vertical-rl !important')
    expect(lookCss(look)).toContain('rt, rp { display: none !important; }')
    expect(cleanLook({ writing: 'up', turn: 'curl', readings: 1 })).toEqual({})
  })

  it('adds rules only for what was asked', () => {
    expect(lookCss(DEFAULT_LOOK)).toBe('')
    const css = lookCss({ ...DEFAULT_LOOK, theme: 'night', justify: true, hyphenate: true })
    expect(css).toContain('text-align: justify')
    expect(css).toContain('hyphens: auto')
    expect(css).toContain('color-scheme: dark')
    const colours = { bg: '#000000', text: '#ffffff', accent: '#3366cc' }
    expect(bookCss({ flow: 'paginated', fontSize: 100, lineHeight: 1.5, font: 'publisher' }, colours)).not.toContain('justify')
  })

  it('keeps a setting changed while the saved ones are still on their way', async () => {
    let answer: (v: unknown) => void = () => undefined
    const client = { preferences: () => new Promise((r) => (answer = r)), savePreferences: vi.fn(async () => ({})) }
    const syncing = syncPrefs(client as unknown as BiblionoxClient)
    setReaderPrefs({ blurCovers: true })
    answer({ locale: null, tour: null, reader: { blurCovers: false, speedWpm: 450 } })
    await syncing
    expect(readerPrefs()).toMatchObject({ blurCovers: true, speedWpm: 450 })
    setReaderPrefs({ blurCovers: false, speedWpm: 300 })
  })

  it('is saved on the server with the other reader settings and comes back from it', async () => {
    vi.useFakeTimers()
    const savePreferences = vi.fn(async () => ({}))
    const client = { preferences: async () => ({ locale: null, tour: null, reader: { page: { theme: 'paper' }, pageBooks: { w: { columns: 1 } } } }), savePreferences }
    await syncPrefs(client as unknown as BiblionoxClient)
    expect(lookFor(readerPrefs(), 'w')).toEqual({ ...DEFAULT_LOOK, theme: 'paper', columns: 1 })
    setReaderPrefs({ page: { theme: 'grey' } })
    await vi.advanceTimersByTimeAsync(1000)
    expect(savePreferences).toHaveBeenCalledWith({ reader: expect.objectContaining({ page: { theme: 'grey' } }) })
  })
})

describe('paper texture', () => {
  it('lies behind the words, and an unknown one is left out', () => {
    const css = lookCss({ ...DEFAULT_LOOK, texture: 'paper' })
    expect(css).toMatch(/html \{ background-image: url\("data:image\/svg\+xml,[^"]+"\) !important/)
    // The page under it must let it through.
    expect(css).toContain('body { background: none !important; }')
    expect(lookCss(DEFAULT_LOOK)).not.toContain('background-image')
    expect(cleanLook({ texture: 'linen' })).toEqual({ texture: 'linen' })
    expect(cleanLook({ texture: 'lava' })).toEqual({})
  })
})

it('gives the margins around the page the same grain', () => {
  expect(grainImage('none')).toBeUndefined()
  expect(lookCss({ ...DEFAULT_LOOK, texture: 'linen' })).toContain(grainImage('linen'))
})
