import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AppContext } from '../src/context'
import { SittingNote } from '../src/journal/SittingNote'
import { setReaderPrefs } from '../src/lib/prefs'

const sitting = { id: 's', seconds: 1380, fromFraction: 0.12, toFraction: 0.2, pages: 24, mood: null as string | null }
const client = { lastSitting: vi.fn<(holdingId: string) => Promise<{ sitting: typeof sitting | null }>>(async () => ({ sitting: { ...sitting } })), setSittingMood: vi.fn(async () => undefined) }
const ui = (route: object) => (
  <AppContext.Provider value={{ client, user: { id: 'u', role: 'user' }, signOut: () => undefined } as never}>
    <SittingNote route={route as never} />
  </AppContext.Provider>
)
const book = { name: 'read', workId: 'w', holdingId: 'h' }
const away = { name: 'work', id: 'w' }

beforeEach(() => setReaderPrefs({ sittingNote: true }))
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

it('sums up the sitting when the book is closed, and keeps how it felt', async () => {
  const { rerender } = render(ui(book))
  expect(client.lastSitting).not.toHaveBeenCalled()
  rerender(ui(away))
  const note = await screen.findByRole('region', { name: 'This sitting' }, { timeout: 4000 })
  expect(client.lastSitting).toHaveBeenCalledWith('h')
  expect(note.textContent).toContain('23')
  expect(note.textContent).toContain('24 pages')
  expect(note.textContent).toContain('12% to 20%')
  fireEvent.click(screen.getByRole('button', { name: 'Gripped' }))
  await waitFor(() => expect(client.setSittingMood).toHaveBeenCalledWith('s', 'gripped'))
  expect(screen.getByRole('button', { name: 'Gripped' }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(screen.queryByRole('region', { name: 'This sitting' })).toBeNull()
})

it('says nothing of a short look, or when it is turned off', async () => {
  client.lastSitting.mockResolvedValueOnce({ sitting: { ...sitting, seconds: 40 } })
  const { rerender } = render(ui(book))
  rerender(ui(away))
  await waitFor(() => expect(client.lastSitting).toHaveBeenCalled(), { timeout: 4000 })
  await new Promise((r) => setTimeout(r, 20))
  expect(screen.queryByRole('region')).toBeNull()
  client.lastSitting.mockClear()
  setReaderPrefs({ sittingNote: false })
  rerender(ui(book))
  rerender(ui(away))
  await new Promise((r) => setTimeout(r, 1700))
  expect(client.lastSitting).not.toHaveBeenCalled()
})
