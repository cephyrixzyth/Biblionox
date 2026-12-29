import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AppContext } from '../src/context'
import { People, Support } from '../src/podcasts/People'
import { EpisodeVideo } from '../src/podcasts/EpisodeVideo'

afterEach(cleanup)

it('names who is in an episode, and links to the ones with a page', () => {
  render(<People people={[{ name: 'Ana', role: 'host', url: 'https://example.org/' }, { name: 'Cy', role: 'cover art designer', url: null }]} />)
  expect(screen.getByRole('link', { name: 'Ana' }).getAttribute('rel')).toContain('noreferrer')
  expect(screen.getByText(/Host/)).toBeTruthy()
  expect(screen.getByText(/cover art designer/)).toBeTruthy()
})

it('shows how to support a show, in its own words when it has some', () => {
  render(<Support funding={[{ url: 'https://example.org/a', text: 'Keep us afloat' }, { url: 'https://example.org/b', text: null }]} />)
  expect(screen.getByRole('link', { name: 'Keep us afloat' })).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Support this show' })).toBeTruthy()
})

it('starts a video where it was left, and saves the place', async () => {
  const save = vi.fn(async () => ({}))
  const ended = vi.fn()
  render(
    <AppContext.Provider value={{ client: { fileUrl: (f: { url: string }) => f.url, saveEpisodeProgress: save } } as never}>
      <EpisodeVideo episode={{ id: 'e', title: 'One', audioUrl: '/v' } as never} at={65} onEnded={ended} />
    </AppContext.Provider>
  )
  const video = screen.getByLabelText('One') as HTMLVideoElement
  Object.defineProperty(video, 'duration', { value: 600 })
  fireEvent.loadedMetadata(video)
  expect(video.currentTime).toBe(65)
  video.currentTime = 80
  fireEvent.timeUpdate(video)
  fireEvent.pause(video)
  await waitFor(() => expect(save).toHaveBeenCalledWith('e', expect.objectContaining({ positionSec: 80, durationSec: 600, finished: false })))
  fireEvent.ended(video)
  await waitFor(() => expect(save).toHaveBeenLastCalledWith('e', expect.objectContaining({ finished: true })))
  expect(ended).toHaveBeenCalled()
})
