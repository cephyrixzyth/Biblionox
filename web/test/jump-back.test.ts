import type { RelocateDetail, View } from 'foliate-js/view.js'
import { afterEach, expect, it, vi } from 'vitest'
import { watchJumps } from '../src/readers/jumpBack'

afterEach(() => vi.useRealTimers())

const at = (fraction: number) => ({ fraction, cfi: `epubcfi(/6/${fraction})` }) as RelocateDetail
function fake() {
  const view = { lastLocation: at(0.1), goTo: vi.fn(async (to: string | number) => void (view.lastLocation = at(Number(to)))) }
  return view as unknown as View & { lastLocation: RelocateDetail }
}

it('tells where a jump started, for a jump that goes somewhere', async () => {
  const view = fake()
  const onJump = vi.fn()
  watchJumps(view, onJump)
  await view.goTo('0.6')
  expect(onJump).toHaveBeenCalledWith(expect.objectContaining({ fraction: 0.1 }))
  expect(view.lastLocation.fraction).toBe(0.6)
  onJump.mockClear()
  await view.goTo('0.6')
  await view.goTo('0.6005')
  expect(onJump).not.toHaveBeenCalled()
})

it('keeps the first place when jumping on from a jump', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const view = fake()
  const onJump = vi.fn()
  const { moved, back } = watchJumps(view, onJump)
  await view.goTo('0.6')
  await view.goTo('0.8')
  expect(onJump.mock.lastCall![0].fraction).toBe(0.1)
  // Reading on from here makes this the place.
  // The pages laid out again, straight after the jump: not reading.
  for (let i = 0; i < 9; i++) {
    view.lastLocation = at(0.8 + (i % 2) / 100)
    moved()
  }
  expect(onJump).not.toHaveBeenCalledWith(null)
  vi.setSystemTime(Date.now() + 5000)
  // Told the same place again and again: not reading either.
  for (let i = 0; i < 9; i++) moved()
  expect(onJump).not.toHaveBeenCalledWith(null)
  for (let i = 1; i <= 5; i++) {
    view.lastLocation = at(0.8 + i / 50)
    moved()
  }
  expect(onJump).toHaveBeenLastCalledWith(null)
  await view.goTo('0.3')
  expect(onJump.mock.lastCall![0].fraction).toBe(0.9)
  await back()
  expect(onJump).toHaveBeenLastCalledWith(null)
})

it('sees a jump whose new place is only told a moment later', async () => {
  const view = fake()
  const onJump = vi.fn()
  view.goTo = vi.fn(async () => undefined)
  const { moved } = watchJumps(view, onJump)
  await view.goTo('0.6')
  expect(onJump).not.toHaveBeenCalled()
  view.lastLocation = at(0.6)
  moved()
  expect(onJump).toHaveBeenCalledWith(expect.objectContaining({ fraction: 0.1 }))
})
