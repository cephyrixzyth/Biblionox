import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NightTheme } from '../src/appearance/NightTheme'
import { nightTheme, setNightTheme, themeAt } from '../src/appearance/themeHours'
import { during, strengthAt } from '../src/lib/evening'
import { readerPrefs, setReaderPrefs } from '../src/lib/prefs'
import { lastBookLink, noteLastBook } from '../src/lib/lastBook'
import { wikipediaUrl } from '../src/readers/LookupPanel'
import { PictureZoom, pictureAt } from '../src/readers/PictureZoom'
import { Warmth } from '../src/readers/Warmth'

const at = (h: number, m = 0) => new Date(2026, 0, 5, h, m)
beforeEach(() => localStorage.clear())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  setReaderPrefs({ warmth: { level: 0, evening: false, from: '20:00', to: '07:00' }, openLast: false, eink: false })
})

it('knows whether a time falls in hours that may run past midnight', () => {
  expect(during('20:00', '07:00', at(23))).toBe(true)
  expect(during('20:00', '07:00', at(6, 59))).toBe(true)
  expect(during('20:00', '07:00', at(7))).toBe(false)
  expect(during('09:00', '17:00', at(12))).toBe(true)
  expect(during('09:00', '17:00', at(18))).toBe(false)
  expect(during('09:00', '09:00', at(9))).toBe(false)
})

it('warms the page little by little over the first half hour', () => {
  expect(strengthAt('20:00', '07:00', at(19, 59))).toBe(0)
  expect(strengthAt('20:00', '07:00', at(20, 15))).toBeCloseTo(0.5)
  expect(strengthAt('20:00', '07:00', at(2))).toBe(1)
})

it('lays the warm tint over the page only when it is due, and never on e-ink', () => {
  vi.useFakeTimers({ now: at(12) })
  setReaderPrefs({ warmth: { level: 40, evening: true, from: '20:00', to: '07:00' } })
  const { container } = render(<Warmth />)
  const tint = () => container.querySelector<HTMLElement>('.warmth')
  expect(tint()).toBeNull()
  act(() => {
    vi.setSystemTime(at(22))
    vi.advanceTimersByTime(60_000)
  })
  expect(tint()?.style.opacity).toBe('0.4')
  act(() => setReaderPrefs({ eink: true }))
  expect(tint()).toBeNull()
})

it('keeps odd saved warmth within reason', () => {
  setReaderPrefs({ warmth: { level: 900, evening: true, from: 'x', to: '07:00' } as never })
  expect(readerPrefs().warmth).toEqual({ level: 70, evening: true, from: '20:00', to: '07:00' })
})

it('changes to the night theme in its hours', () => {
  expect(themeAt('light', { on: true, theme: 'black', from: '21:00', to: '06:00' }, at(22))).toBe('black')
  expect(themeAt('light', { on: true, theme: 'black', from: '21:00', to: '06:00' }, at(12))).toBe('light')
  expect(themeAt('light', { on: false, theme: 'black', from: '21:00', to: '06:00' }, at(22))).toBe('light')
})

it('offers the night theme and keeps the choice', () => {
  render(<NightTheme />)
  fireEvent.click(screen.getByLabelText('Change theme by the clock'))
  fireEvent.change(screen.getByLabelText('Theme for these hours'), { target: { value: 'claret' } })
  fireEvent.change(screen.getByLabelText('From'), { target: { value: '22:30' } })
  expect(nightTheme()).toMatchObject({ on: true, theme: 'claret', from: '22:30' })
  act(() => setNightTheme({ on: false }))
})

it('enlarges a picture that is tapped, but not an ornament or one that is a link', () => {
  const doc = new DOMParser().parseFromString('<p><img id="a" src="blob:x" alt="A map"><a href="#n"><img id="b" src="blob:y"></a><img id="c" src="blob:z"></p>', 'text/html')
  const sized = (id: string, w: number) => Object.defineProperties(doc.getElementById(id)!, { naturalWidth: { value: w }, naturalHeight: { value: w } })
  sized('a', 600)
  sized('b', 600)
  sized('c', 20)
  expect(pictureAt(doc.getElementById('a'))).toEqual({ src: 'blob:x', alt: 'A map' })
  expect(pictureAt(doc.getElementById('b'))).toBeNull()
  expect(pictureAt(doc.getElementById('c'))).toBeNull()
  expect(pictureAt(doc.querySelector('p'))).toBeNull()
})

it('zooms the open picture and closes', () => {
  const close = vi.fn()
  render(<PictureZoom picture={{ src: 'blob:x', alt: 'A map' }} onClose={close} />)
  const img = screen.getByRole('img', { name: 'A map' })
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
  expect(img.style.width).toBe('150%')
  fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }))
  expect(img.style.width).toBe('100%')
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(close).toHaveBeenCalled()
})

it('links to Wikipedia in the language of the book', () => {
  expect(wikipediaUrl('mar & tierra', 'es-MX')).toBe('https://es.wikipedia.org/w/index.php?search=mar%20%26%20tierra')
  expect(wikipediaUrl('x', null)).toMatch(/^https:\/\/en\./)
  expect(wikipediaUrl('x', '../evil')).toMatch(/^https:\/\/en\.wikipedia\.org\//)
})

it('leads back to the last book only when asked to, and only for the same person', () => {
  noteLastBook('u1', 'w', 'h')
  expect(lastBookLink('u1')).toBeNull()
  setReaderPrefs({ openLast: true })
  expect(lastBookLink('u1')).toBe('#/read/w/h')
  expect(lastBookLink('u2')).toBeNull()
})
