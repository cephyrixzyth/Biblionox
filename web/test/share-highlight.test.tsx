import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { drawQuote, fitQuote } from '../src/share/quoteImage'
import { ShareHighlight } from '../src/share/ShareHighlight'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

/** Every character half as wide as the type is tall. */
const measure = (text: string, size: number) => (Array.from(text).length * size) / 2

it('keeps a short quote large', () => {
  const fit = fitQuote('A short line.', 888, 700, measure)
  expect(fit).toEqual({ size: 72, lines: ['A short line.'], cut: false })
})

it('shrinks a longer quote before cutting it', () => {
  const fit = fitQuote('word '.repeat(120), 888, 700, measure)
  expect(fit.size).toBeLessThan(72)
  expect(fit.cut).toBe(false)
  expect(fit.lines.every((l) => measure(l, fit.size) <= 888)).toBe(true)
})

it('cuts a very long quote at a word, inside the space', () => {
  const fit = fitQuote('lantern, '.repeat(900), 888, 700, measure)
  expect(fit.cut).toBe(true)
  expect(fit.size).toBe(32)
  expect(fit.lines.length * fit.size * 1.42).toBeLessThanOrEqual(700)
  expect(fit.lines.at(-1)).toMatch(/lantern…$/)
  expect(measure(fit.lines.at(-1)!, fit.size)).toBeLessThanOrEqual(888)
})

it('breaks text that has no spaces', () => {
  const fit = fitQuote('字'.repeat(100), 888, 700, measure)
  expect(fit.lines.length).toBeGreaterThan(1)
  expect(fit.lines.join('')).toBe('字'.repeat(100))
})

it('draws the quote, title and author', () => {
  const written: string[] = []
  const ctx = { fillRect: () => undefined, drawImage: () => undefined, fillText: (t: string) => written.push(t), measureText: (t: string) => ({ width: t.length * 10 }) }
  const canvas = document.createElement('canvas')
  vi.spyOn(canvas, 'getContext').mockReturnValue(ctx as never)
  expect(drawQuote(canvas, { text: 'Tides keep time.', title: 'Harbor Signal', author: 'Sam Reader' }, 'ink', null)).toBe(true)
  expect(written).toEqual(['Tides keep time.', 'Harbor Signal', 'Sam Reader'])
})

it('opens with a choice of designs and closes again', () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  render(<ShareHighlight quote={{ text: 'Tides keep time.', title: 'Harbor Signal' }} />)
  fireEvent.click(screen.getByRole('button', { name: 'Share as picture' }))
  expect(screen.getByRole('img', { name: /Tides keep time/ })).toBeDefined()
  expect(screen.getAllByRole('radio')).toHaveLength(4)
  expect(screen.getByRole('button', { name: 'Download' })).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(screen.queryByRole('img')).toBeNull()
})
