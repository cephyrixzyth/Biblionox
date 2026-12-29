import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readerPrefs, setReaderPrefs } from '../src/lib/prefs'
import { ComfortMenu } from '../src/readers/ComfortMenu'
import { PageLookSettings } from '../src/readers/PageLookSettings'

vi.mock('../src/context', () => ({ useApp: () => ({ client: { readingFeatures: async () => null } }) }))

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  setReaderPrefs({ turnSeconds: 30, breakEvery: 0, pageFilter: { tint: 'none', brightness: 100, contrast: 100 }, page: {}, pageBooks: {} })
})
const wait = (seconds: number) => act(() => vi.advanceTimersByTime(seconds * 1000))

it('turns pages by itself until stopped, and a turn by hand starts the count again', () => {
  setReaderPrefs({ turnSeconds: 10 })
  const onTurn = vi.fn()
  const { rerender } = render(<ComfortMenu onTurn={onTurn} place={1} />)
  fireEvent.click(screen.getByRole('button', { name: 'Comfort' }))
  fireEvent.click(screen.getByRole('button', { name: 'Start turning' }))
  wait(9)
  rerender(<ComfortMenu onTurn={onTurn} place={2} />)
  wait(9)
  expect(onTurn).not.toHaveBeenCalled()
  wait(2)
  expect(onTurn).toHaveBeenCalledExactlyOnceWith('next')
  fireEvent.click(screen.getByRole('button', { name: 'Stop turning' }))
  wait(60)
  expect(onTurn).toHaveBeenCalledTimes(1)
})

it('suggests a break after the chosen time, and again only after as long once more', () => {
  setReaderPrefs({ breakEvery: 20 })
  render(<ComfortMenu onTurn={() => undefined} place={1} />)
  wait(19 * 60)
  expect(screen.queryByText(/Rest your eyes/)).toBeNull()
  wait(61)
  expect(screen.getByText(/reading for 20 minutes/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Keep reading' }))
  wait(5)
  expect(screen.queryByText(/Rest your eyes/)).toBeNull()
})

it('offers page colours only for pages that are pictures', () => {
  const { unmount } = render(<ComfortMenu onTurn={() => undefined} place={1} />)
  fireEvent.click(screen.getByRole('button', { name: 'Comfort' }))
  expect(screen.queryByLabelText('Page colour')).toBeNull()
  unmount()
  render(<ComfortMenu onTurn={() => undefined} place={1} pictures />)
  fireEvent.click(screen.getByRole('button', { name: 'Comfort' }))
  fireEvent.change(screen.getByLabelText('Page colour'), { target: { value: 'night' } })
  expect(readerPrefs().pageFilter.tint).toBe('night')
})

it('lets a person choose their own page colours and warns when they are hard to read', () => {
  render(<PageLookSettings workId="w" />)
  fireEvent.click(screen.getByRole('radio', { name: /Your own/ }))
  fireEvent.change(screen.getByLabelText('Page colour'), { target: { value: '#777777' } })
  fireEvent.change(screen.getByLabelText('Text colour'), { target: { value: '#808080' } })
  expect(readerPrefs().page).toMatchObject({ theme: 'own', ownBg: '#777777', ownText: '#808080' })
  expect(screen.getByRole('alert').textContent).toMatch(/hard to read/)
})
