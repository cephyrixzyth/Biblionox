import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AppContext } from '../src/context'
import { FamilyPage } from '../src/family/FamilyPage'
import { LimitGate } from '../src/family/LimitGate'
import { Stickers } from '../src/family/Stickers'
import { PlayerProvider } from '../src/player/Player'

const sticker = { id: 's', picture: '⭐', note: 'Well read!', from: 'mum', at: '2026-07-01T00:00:00Z', isNew: true }
const child = { id: 'c', username: 'sprout', limits: { dailyMinutes: 30, quietFrom: null, quietTo: null, tz: 'UTC' }, minutesToday: 12, minutesWeek: 95, finishedWeek: 1, reading: [{ workId: 'w', title: 'The Calm Sea', fraction: 0.4 }], stickers: [sticker] }
const now = { stop: null as string | null, dailyMinutes: 30, minutesLeft: 18, until: null as string | null }
const client = {
  family: vi.fn(async () => ({ children: [child], pictures: ['⭐', '🦊'] })),
  saveFamilyLimits: vi.fn(async (_id: string, l: object) => ({ ...child.limits, ...l })),
  giveSticker: vi.fn(async () => ({ ...sticker, id: 't', picture: '🦊' })),
  takeSticker: vi.fn(async () => undefined),
  stickers: vi.fn(async () => ({ stickers: [sticker] })),
  stickersSeen: vi.fn(async () => undefined),
  myLimits: vi.fn(async () => now),
  queue: async () => ({ items: [] })
}
const show = (el: React.ReactNode, isChild = true) => render(<AppContext.Provider value={{ client, user: { id: 'c', role: 'user', child: isChild }, signOut: () => undefined } as never}><PlayerProvider>{el}</PlayerProvider></AppContext.Provider>)

beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
  Object.assign(now, { stop: null, minutesLeft: 18, until: null })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it("shows a child's reading, and sets their limits", async () => {
  show(<FamilyPage />)
  const box = await screen.findByRole('region', { name: 'sprout' })
  expect(box.textContent).toContain('12 minutes today')
  expect(within(box).getByRole('link', { name: 'The Calm Sea' })).toBeTruthy()
  expect(box.textContent).toContain('40%')
  fireEvent.change(within(box).getByLabelText('Minutes a day'), { target: { value: '45' } })
  fireEvent.click(within(box).getByLabelText('Close the books at bedtime'))
  fireEvent.change(within(box).getByLabelText('From'), { target: { value: '20:30' } })
  fireEvent.click(within(box).getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(client.saveFamilyLimits).toHaveBeenCalledWith('c', { dailyMinutes: 45, quietFrom: '20:30', quietTo: '07:00', tz: expect.any(String) }))
  expect((await within(box).findByRole('status')).textContent).toBe('Saved')
})

it('gives a sticker', async () => {
  show(<FamilyPage />)
  const box = await screen.findByRole('region', { name: 'sprout' })
  fireEvent.click(within(box).getByRole('radio', { name: '🦊' }))
  fireEvent.change(within(box).getByLabelText('A few words with it'), { target: { value: 'Clever' } })
  fireEvent.click(within(box).getByRole('button', { name: 'Give the sticker' }))
  await waitFor(() => expect(client.giveSticker).toHaveBeenCalledWith('c', { picture: '🦊', note: 'Clever' }))
  await waitFor(() => expect(within(box).getAllByRole('listitem').some((l) => l.textContent?.includes('🦊'))).toBe(true))
})

it('covers the book when the time is up, and says so elsewhere', async () => {
  Object.assign(now, { stop: 'time', minutesLeft: 0 })
  show(<LimitGate reading />)
  expect((await screen.findByRole('alertdialog')).textContent).toContain("Today's reading time is used up")
  cleanup()
  Object.assign(now, { stop: 'bedtime', until: '07:00' })
  show(<LimitGate reading={false} />)
  expect((await screen.findByRole('status')).textContent).toContain('07:00')
  expect(screen.queryByRole('alertdialog')).toBeNull()
})

it('gives a warning near the end, and asks nothing for a grown-up', async () => {
  now.minutesLeft = 4
  show(<LimitGate reading />)
  expect((await screen.findByRole('status')).textContent).toContain('4 minutes left')
  cleanup()
  client.myLimits.mockClear()
  show(<LimitGate reading />, false)
  expect(client.myLimits).not.toHaveBeenCalled()
})

it('shows a child their stickers, the new ones once', async () => {
  show(<Stickers />)
  expect((await screen.findByRole('region', { name: 'Your stickers' })).textContent).toContain('Well read!')
  expect(screen.getByText('New')).toBeTruthy()
  await waitFor(() => expect(client.stickersSeen).toHaveBeenCalled())
})
