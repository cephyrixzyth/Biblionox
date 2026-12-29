import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AppContext } from '../src/context'
import { bedtimeMinutes } from '../src/player/bedtime'
import { BigPlayer } from '../src/player/BigPlayer'
import { noteJump, type Jump } from '../src/player/jumps'
import { PlayerProvider, SleepPanel, Transport, usePlayer } from '../src/player/Player'
import { readerPrefs, setReaderPrefs } from '../src/lib/prefs'

const bed = { on: true, from: '21:00', to: '06:00', minutes: 30 }
beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
    this.dispatchEvent(new Event('play'))
  })
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  setReaderPrefs({ bedtime: { ...bed, on: false } })
})

it('remembers where a jump left from, and takes one drag as one jump', () => {
  let list: Jump[] = []
  list = noteJump(list, 100, 130, 0)
  expect(list).toEqual([])
  list = noteJump(list, 100, 900, 1000)
  list = noteJump(list, 900, 2000, 1500)
  expect(list.map((j) => j.from)).toEqual([100])
  list = noteJump(list, 2000, 50, 60_000)
  expect(list.map((j) => j.from)).toEqual([100, 2000])
})

it('sets the sleep timer by itself at bedtime only', () => {
  expect(bedtimeMinutes(bed, new Date(2026, 0, 5, 22))).toBe(30)
  expect(bedtimeMinutes(bed, new Date(2026, 0, 5, 12))).toBeNull()
  expect(bedtimeMinutes({ ...bed, on: false }, new Date(2026, 0, 5, 22))).toBeNull()
})

const client = { queue: async () => ({ items: [] }), listeningSettings: async () => Promise.reject(new Error('x')), updateProgress: async () => undefined, saveProgress: async () => undefined, fileUrl: () => 'x' }
const work = { id: 'w', title: 'Chorus', contributors: [] }
const files = [{ id: 'f', name: 'a.mp3', format: 'mp3', mime: 'audio/mpeg', size: 1, trackIndex: 0, durationSec: 3600, chapters: [{ title: 'One', start: 0, end: 1800 }, { title: 'Two', start: 1800, end: 3600 }], url: '/a' }]
let player: ReturnType<typeof usePlayer>
function Inner() {
  player = usePlayer()
  return player.session ? (
    <>
      <Transport />
      <SleepPanel onDone={() => undefined} />
      <BigPlayer onClose={() => undefined} />
    </>
  ) : null
}
async function play() {
  render(
    <AppContext.Provider value={{ client, user: { id: 'u' }, signOut: () => undefined } as never}>
      <PlayerProvider>
        <Inner />
      </PlayerProvider>
    </AppContext.Provider>
  )
  await act(async () => player.start(work as never, 'h', files as never, 100))
}

it('goes back to where a jump left from', async () => {
  await play()
  expect(screen.queryByRole('button', { name: /Back to 1:40/ })).toBeNull()
  act(() => player.seek(2000))
  fireEvent.click(screen.getAllByRole('button', { name: 'Back to 1:40' })[0])
  expect(player.position).toBe(100)
  expect(screen.queryByRole('button', { name: /Back to/ })).toBeNull()
})

it('starts the bedtime timer when something plays, and leaves it off once switched off', async () => {
  vi.useFakeTimers({ now: new Date(2026, 0, 5, 22), shouldAdvanceTime: true })
  setReaderPrefs({ bedtime: bed })
  await play()
  expect(player.sleep).toMatchObject({ kind: 'minutes', minutes: 30 })
  act(() => player.setSleep('off'))
  await act(async () => player.start(work as never, 'h', files as never, 100))
  expect(player.sleep).toBeNull()
})

it('lets the bedtime timer be set where the sleep timer is', async () => {
  await play()
  fireEvent.click(screen.getByLabelText('Set it by itself at bedtime'))
  fireEvent.change(screen.getByLabelText('Stop after'), { target: { value: '45' } })
  expect(readerPrefs().bedtime).toMatchObject({ on: true, minutes: 45 })
})

it('has a big-button player that moves by chapter', async () => {
  await play()
  const big = screen.getByRole('dialog', { name: 'Big buttons' })
  expect(big.textContent).toContain('Chorus')
  expect(big.textContent).toContain('One')
  fireEvent.click(screen.getByRole('button', { name: 'Next chapter' }))
  expect(player.position).toBe(1800)
  fireEvent.click(screen.getByRole('button', { name: 'Previous chapter' }))
  expect(player.position).toBe(0)
})
