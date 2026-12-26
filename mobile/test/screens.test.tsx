import { BiblionoxClient, type WorkDetail } from '@biblionox/api-client'
import { fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library'
import { TrackPlayer } from 'react-native-nitro-player'

const work: WorkDetail = {
  id: 'w1',
  title: 'The Keeper',
  subtitle: null,
  sortTitle: null,
  language: 'en',
  contributors: [{ id: 'c1', name: 'Ada Example', role: 'author' }],
  series: [{ id: 's1', name: 'Lights', position: '2' }],
  formats: ['audiobook', 'ebook'],
  addedAt: '2026-01-01T00:00:00Z',
  description: '<p>A keeper and a storm.</p>',
  progress: { h1: { fraction: 0.5, positionSec: 150, locator: null, finished: false, device: 'web', at: '2026-01-02T00:00:00Z' } },
  editions: [
    {
      id: 'e1',
      format: 'audiobook',
      language: 'en',
      publisher: null,
      releaseDate: null,
      isbn: null,
      durationSec: 300,
      contributors: [],
      holdings: [
        {
          id: 'h1',
          kind: 'local',
          libraryId: 'l1',
          store: null,
          room: null,
          shelf: null,
          files: [
            { id: 'a1', name: '01.mp3', format: 'mp3', mime: 'audio/mpeg', size: 1, trackIndex: 1, durationSec: 150, chapters: null, url: '/f/a1' },
            { id: 'a2', name: '02.mp3', format: 'mp3', mime: 'audio/mpeg', size: 1, trackIndex: 2, durationSec: 150, chapters: null, url: '/f/a2' }
          ]
        }
      ]
    },
    {
      id: 'e2',
      format: 'ebook',
      language: 'en',
      publisher: null,
      releaseDate: null,
      isbn: null,
      durationSec: null,
      contributors: [],
      holdings: [
        {
          id: 'h2',
          kind: 'local',
          libraryId: 'l1',
          store: null,
          room: null,
          shelf: null,
          files: [{ id: 'b1', name: 'keeper.epub', format: 'epub', mime: 'application/epub+zip', size: 1, trackIndex: null, durationSec: null, chapters: null, url: '/f/b1' }]
        }
      ]
    },
    { id: 'e3', format: 'physical', language: 'en', publisher: null, releaseDate: null, isbn: null, durationSec: null, contributors: [], holdings: [{ id: 'h3', kind: 'physical', libraryId: null, store: null, room: 'Study', shelf: 'B3' }] }
  ]
}

const okFetch = (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch
const mockClient = new BiblionoxClient('http://nas.local', 'tok', okFetch)
mockClient.work = jest.fn(async () => work)
mockClient.similarWorks = jest.fn(async () => ({ works: [{ ...work, id: 'w2', title: 'Another Light', series: [], shares: { author: null, tags: ['lighthouses', 'storms'] } }] }))

jest.mock('../src/session', () => ({
  useSession: () => ({ client: mockClient, ready: true, server: 'http://nas.local', user: { id: 'u1', username: 'reader', role: 'admin' } }),
  deviceName: () => 'Biblionox for test'
}))

describe('book page', () => {
  it('offers to resume, read, and shows the printed copy', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Book = require('../app/book/[id]').default
    const Player = () => null
    await renderRouter({ 'book/[id]': Book, player: Player }, { initialUrl: '/book/w1' })
    expect(await screen.findByText('Resume at 2:30')).toBeTruthy()
    expect(screen.getByText('Read EPUB')).toBeTruthy()
    expect(screen.getByText('Printed copy: Study, B3')).toBeTruthy()
    expect(screen.getByText('Lights, book 2')).toBeTruthy()
    expect(screen.getByText('A keeper and a storm.')).toBeTruthy()
    expect(await screen.findByText('Another Light')).toBeTruthy()
    expect(screen.getByText('Also about: lighthouses, storms')).toBeTruthy()

    fireEvent.press(screen.getByTestId('listen-h1'))
    await waitFor(() => expect(TrackPlayer.play).toHaveBeenCalled())
    // 150 s is the start of the second track.
    expect(TrackPlayer.playSong).toHaveBeenCalledWith('h1:a2', expect.any(String))
  })
})
