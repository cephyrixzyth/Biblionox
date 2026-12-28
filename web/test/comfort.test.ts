import { expect, it } from 'vitest'
import { breakDue, cleanFilter, filterCss, padTurn, turnDue } from '../src/readers/comfort'
import { cleanLook, DEFAULT_LOOK, lookCss, pageColours, readable } from '../src/readers/pageLook'

it('turns the page after the chosen seconds, counting only time the page was in view', () => {
  expect(turnDue({ since: 1000, now: 30_000, seconds: 30, held: 0 })).toBe(false)
  expect(turnDue({ since: 1000, now: 31_000, seconds: 30, held: 0 })).toBe(true)
  expect(turnDue({ since: 1000, now: 31_000, seconds: 30, held: 5000 })).toBe(false)
})

it('reads a press on a controller once, however long it is held', () => {
  const pad = (...down: number[]) => ({ buttons: Array.from({ length: 16 }, (_, i) => ({ pressed: down.includes(i) })) })
  expect(padTurn(pad(5), new Set())).toEqual({ turn: 'next', down: new Set([5]) })
  expect(padTurn(pad(5), new Set([5]))).toEqual({ turn: null, down: new Set([5]) })
  expect(padTurn(pad(14), new Set()).turn).toBe('prev')
  expect(padTurn(pad(9), new Set()).turn).toBeNull()
})

it('suggests a break only when asked to, after that many minutes of reading', () => {
  expect(breakDue(60 * 60_000, 0)).toBe(false)
  expect(breakDue(19 * 60_000, 20)).toBe(false)
  expect(breakDue(20 * 60_000, 20)).toBe(true)
})

it('makes a page filter, and none when nothing was changed', () => {
  expect(filterCss(cleanFilter(null))).toBe('')
  expect(filterCss(cleanFilter({ tint: 'night', brightness: 90 }))).toBe('invert(1) hue-rotate(180deg) brightness(90%)')
  expect(cleanFilter({ tint: 'pink', brightness: 900, contrast: 'x' })).toEqual({ tint: 'none', brightness: 150, contrast: 100 })
})

it('keeps page colours of your own only when they are colours', () => {
  expect(cleanLook({ theme: 'own', ownBg: '#102030', ownText: 'red;}' })).toEqual({ theme: 'own', ownBg: '#102030' })
  const look = { ...DEFAULT_LOOK, theme: 'own' as const, ownBg: '#101010', ownText: '#eeeeee' }
  expect(pageColours(look)).toEqual({ bg: '#101010', text: '#eeeeee', accent: '#eeeeee', scheme: 'dark' })
  expect(readable('#101010', '#eeeeee')).toBe(true)
  expect(readable('#777777', '#888888')).toBe(false)
})

it('spaces letters, words and paragraphs only when asked', () => {
  expect(lookCss(DEFAULT_LOOK)).toBe('')
  const css = lookCss({ ...DEFAULT_LOOK, letters: 0.05, words: 0.1, paragraphs: 1 })
  expect(css).toContain('letter-spacing: 0.05em')
  expect(css).toContain('word-spacing: 0.1em')
  expect(css).toContain('margin-block: 0 1em')
  expect(cleanLook({ letters: 9, words: -1, paragraphs: Number.NaN })).toEqual({ letters: 0.3, words: 0 })
})
