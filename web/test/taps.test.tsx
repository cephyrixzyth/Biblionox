import { cleanTaps, tapAt, TAP_LAYOUTS, tapLayoutOf } from '@biblionox/api-client'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { readerPrefs, setReaderPrefs } from '../src/lib/prefs'
import { TapSettings } from '../src/prefs/TapSettings'
import { ReaderChrome } from '../src/readers/ReaderChrome'
import { toggleBar } from '../src/readers/taps'

afterEach(() => {
  cleanup()
  setReaderPrefs({ taps: null })
})

it('finds what a tap does by where it lands', () => {
  const { sides, onehand } = TAP_LAYOUTS
  expect([10, 150, 290].map((x) => tapAt(sides, x, 50, 300, 600))).toEqual(['prev', 'menu', 'next'])
  // A right-to-left book goes on to the left.
  expect([10, 150, 290].map((x) => tapAt(sides, x, 50, 300, 600, true))).toEqual(['next', 'menu', 'prev'])
  expect(tapAt(onehand, 150, 590, 300, 600)).toBe('next')
  expect(tapAt(onehand, 150, 10, 300, 600)).toBe('menu')
  // Just outside the page counts as its edge.
  expect(tapAt(sides, 301, 700, 300, 600)).toBe('next')
})

it('keeps only a whole layout of known actions', () => {
  expect(cleanTaps(['next'])).toBeNull()
  expect(cleanTaps(Array(9).fill('explode'))).toBeNull()
  expect(cleanTaps([...TAP_LAYOUTS.sides])).toEqual(TAP_LAYOUTS.sides)
  expect(tapLayoutOf([...TAP_LAYOUTS.onehand])).toBe('onehand')
  expect(tapLayoutOf(Array(9).fill('next'))).toBe('own')
})

it('picks a layout, or sets each part of the page', () => {
  render(<TapSettings />)
  expect((screen.getByLabelText('What a tap on the page does') as HTMLSelectElement).value).toBe('off')
  fireEvent.change(screen.getByLabelText('What a tap on the page does'), { target: { value: 'sides' } })
  expect(readerPrefs().taps).toEqual(TAP_LAYOUTS.sides)
  fireEvent.click(screen.getByRole('button', { name: 'Top left: Back' }))
  expect(readerPrefs().taps![0]).toBe('menu')
  expect((screen.getByLabelText('What a tap on the page does') as HTMLSelectElement).value).toBe('own')
  fireEvent.change(screen.getByLabelText('What a tap on the page does'), { target: { value: 'off' } })
  expect(readerPrefs().taps).toBeNull()
})

it('a tap puts the bar away and brings it back', () => {
  render(<ReaderChrome workId="w" title="Low Water" />)
  act(toggleBar)
  expect(screen.queryByRole('link', { name: 'Back to book' })).toBeNull()
  act(toggleBar)
  expect(screen.getByRole('link', { name: 'Back to book' })).toBeTruthy()
})
