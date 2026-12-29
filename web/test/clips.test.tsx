import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { audioLocator, clipLocator, locatorEnd, locatorSeconds } from '@biblionox/api-client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AppContext } from '../src/context'
import { BookmarksPanel, PlayerProvider, usePlayer } from '../src/player/Player'
import { sampleStart } from '../src/player/Sample'
import * as tools from '../src/tools/api'

const add = vi.fn(async () => ({}))
const kept = { id: 'c', kind: 'bookmark', locator: '#t=70,85', text: 'One', note: 'The good bit', workId: 'w' }
const client = { queue: async () => ({ items: [] }), listeningSettings: async () => Promise.reject(new Error('x')), updateProgress: async () => undefined, saveProgress: async () => undefined, fileUrl: () => 'x', annotations: async () => ({ annotations: [kept] }), addAnnotation: add }
const files = [{ id: 'f', name: 'a.mp3', format: 'mp3', mime: 'audio/mpeg', size: 1, trackIndex: 0, durationSec: 3600, chapters: [{ title: 'One', start: 0, end: 3600 }], url: '/a' }]
let player: ReturnType<typeof usePlayer>
const pause = vi.fn()
beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
    this.dispatchEvent(new Event('play'))
  })
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(pause)
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  add.mockClear()
  pause.mockClear()
})
function Inner() {
  player = usePlayer()
  return player.session ? <BookmarksPanel /> : null
}
async function play(at: number) {
  render(
    <AppContext.Provider value={{ client, user: { id: 'u' }, signOut: () => undefined } as never}>
      <PlayerProvider>
        <Inner />
      </PlayerProvider>
    </AppContext.Provider>
  )
  await act(async () => player.start({ id: 'w', title: 'Chorus', contributors: [] } as never, 'h', files as never, at))
}

it('writes a clip as a place with an end, which still reads as a place', () => {
  expect(clipLocator(70.04, 85)).toBe('#t=70,85')
  expect(locatorSeconds('#t=70,85')).toBe(70)
  expect(locatorEnd('#t=70,85')).toBe(85)
  expect(locatorEnd(audioLocator(70))).toBeNull()
})

it('keeps the last half minute as a clip, or from here to there', async () => {
  await play(100)
  fireEvent.click(screen.getByRole('button', { name: 'Clip the last 30 seconds' }))
  await waitFor(() => expect(add).toHaveBeenCalledWith(expect.objectContaining({ kind: 'bookmark', locator: '#t=70,100' })))
  fireEvent.click(screen.getByRole('button', { name: 'Start a clip here' }))
  act(() => player.seek(130))
  fireEvent.click(screen.getByRole('button', { name: 'End the clip at 2:10' }))
  await waitFor(() => expect(add).toHaveBeenLastCalledWith(expect.objectContaining({ locator: '#t=100,130' })))
})

it('plays a clip to its end and stops there', async () => {
  await play(100)
  fireEvent.click(await screen.findByRole('button', { name: 'Play the clip from 1:10 to 1:25' }))
  expect(player.position).toBe(70)
  const el = document.querySelector('audio')!
  // The file has loaded, which the test's audio element never says by itself.
  fireEvent.loadedMetadata(el)
  el.currentTime = 80
  fireEvent.timeUpdate(el)
  expect(pause).not.toHaveBeenCalled()
  el.currentTime = 85.1
  fireEvent.timeUpdate(el)
  expect(pause).toHaveBeenCalled()
})

it('downloads a clip as a sound file', async () => {
  const get = vi.spyOn(tools, 'download').mockResolvedValue(undefined)
  await play(100)
  fireEvent.click(await screen.findByRole('button', { name: 'Download the clip' }))
  await waitFor(() => expect(get).toHaveBeenCalledWith('/holdings/h/clip?from=70&to=85', 'Chorus 1.10.mp3'))
})

it('takes a sample from a little way in, past the opening credits', () => {
  expect(sampleStart(3600, [{ start: 0 }, { start: 90 }, { start: 1800 }])).toBe(90)
  expect(sampleStart(36_000, [{ start: 0 }])).toBe(180)
  expect(sampleStart(100, [])).toBe(0)
})
