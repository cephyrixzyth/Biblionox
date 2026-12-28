import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { readerPrefs, setReaderPrefs } from '../src/lib/prefs'
import { ComfortMenu } from '../src/readers/ComfortMenu'
import { Magnifier } from '../src/readers/Magnifier'
import { MarkStyle } from '../src/readers/MarkStyle'
import { styleOf } from '../src/readers/markStyles'
import { findPage } from '../src/readers/printPages'
import { ReaderClock } from '../src/readers/ReaderClock'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  setReaderPrefs({ clock: false, keepAwake: false })
})

it('reads how a mark is drawn, falling back to a plain highlight', () => {
  expect(styleOf({ data: { style: 'underline' } })).toBe('underline')
  expect(styleOf({ data: null })).toBe('highlight')
  expect(styleOf({ data: { style: 'blink' as never } })).toBe('highlight')
})

it('changes the colour and the style on their own', () => {
  const onChange = vi.fn()
  render(<MarkStyle color="#f5c542" style="highlight" onChange={onChange} />)
  fireEvent.click(screen.getByRole('button', { name: 'Wavy line' }))
  expect(onChange).toHaveBeenLastCalledWith({ color: '#f5c542', style: 'squiggly' })
  fireEvent.click(screen.getByRole('button', { name: 'Green' }))
  expect(onChange.mock.lastCall![0].style).toBe('highlight')
  expect(onChange.mock.lastCall![0].color).not.toBe('#f5c542')
  expect(screen.getByRole('button', { name: 'Highlighter' }).getAttribute('aria-pressed')).toBe('true')
})

it('finds a printed page by its label, or the last one before a missing number', () => {
  const pages = [{ label: 'iv', href: 'a' }, { label: '1', href: 'b' }, { label: '2', href: 'c' }, { label: '5', href: 'd' }]
  expect(findPage(pages, ' IV ')?.href).toBe('a')
  expect(findPage(pages, '2')?.href).toBe('c')
  expect(findPage(pages, '4')?.href).toBe('c')
  expect(findPage(pages, '0')).toBeNull()
  expect(findPage(pages, 'x')).toBeNull()
})

it('shows the time only when asked to, and keeps it right', () => {
  vi.useFakeTimers({ now: new Date(2026, 0, 5, 9, 41, 30) })
  render(<ReaderClock />)
  expect(screen.queryByRole('time')).toBeNull()
  act(() => setReaderPrefs({ clock: true }))
  const shown = screen.getByRole('time').textContent
  expect(shown).toContain('41')
  act(() => vi.advanceTimersByTime(61_000))
  expect(screen.getByRole('time').textContent).toContain('42')
})

it('keeps the screen on while a book is open, and lets go when it closes', async () => {
  const release = vi.fn(async () => undefined)
  const request = vi.fn(async () => ({ release }))
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { wakeLock: { request } }))
  const { unmount } = render(<ComfortMenu onTurn={() => undefined} place={1} />)
  expect(request).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Comfort' }))
  await act(async () => fireEvent.click(screen.getByLabelText('Keep the screen on')))
  expect(readerPrefs().keepAwake).toBe(true)
  expect(request).toHaveBeenCalledWith('screen')
  // The browser lets go by itself when the page is hidden, so it is asked again on return.
  await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
  expect(request).toHaveBeenCalledTimes(2)
  unmount()
  await act(async () => undefined)
  expect(release).toHaveBeenCalled()
})

it('magnifies the part of the page under the pointer', () => {
  render(
    <Magnifier on>
      <img alt="Page 1" src="one.jpg" />
    </Magnifier>
  )
  const page = screen.getByAltText('Page 1')
  page.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 600, right: 400, bottom: 600 }) as DOMRect
  fireEvent.pointerMove(page, { clientX: 100, clientY: 300 })
  const lens = document.querySelector<HTMLElement>('.magnifier')!
  expect(lens.style.backgroundImage).toContain('one.jpg')
  expect(lens.style.backgroundSize).toBe('1000px 1500px')
  // The spot under the pointer sits in the middle of the lens.
  expect(lens.style.backgroundPosition).toBe('-150px -650px')
  fireEvent.pointerLeave(page.parentElement!)
  expect(document.querySelector('.magnifier')).toBeNull()
})
