import { BiblionoxClient, buildTimeline, type FileInfo, type WorkDetail } from '@biblionox/api-client'
import { PlayerQueue, TrackPlayer } from 'react-native-nitro-player'
import { audioBook, audioHoldings, resumeTarget, trackId } from '../src/player/book'
import { androidAutoLibrary, carPlayRoot } from '../src/player/car'
import { addressMoved, playBook, playerState, seekBook, togglePlay, tracksFor } from '../src/player/controller'

const okFetch = (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch

const file = (id: string, trackIndex: number, durationSec: number): FileInfo => ({
  id,
  name: `${id}.mp3`,
  format: 'mp3',
  mime: 'audio/mpeg',
  size: 100,
  trackIndex,
  durationSec,
  chapters: null,
  url: `/api/v2/files/${id}`
})

const work: WorkDetail = {
  id: 'w1',
  title: 'Harbor Signal',
  subtitle: null,
  sortTitle: null,
  language: 'en',
  contributors: [{ id: 'c1', name: 'Ada Example', role: 'author' }],
  series: [],
  formats: ['audiobook', 'ebook'],
  addedAt: '2026-01-01T00:00:00Z',
  description: null,
  editions: [
    {
      id: 'e1',
      format: 'audiobook',
      language: 'en',
      publisher: null,
      releaseDate: null,
      isbn: null,
      durationSec: 160,
      contributors: [],
      holdings: [{ id: 'h1', kind: 'local', libraryId: 'l1', store: null, room: null, shelf: null, files: [file('t2', 2, 80), file('t1', 1, 80)] }]
    },
    { id: 'e2', format: 'ebook', language: 'en', publisher: null, releaseDate: null, isbn: null, durationSec: null, contributors: [], holdings: [] }
  ]
}

describe('audiobooks', () => {
  it('lays tracks end to end in order', () => {
    expect(audioHoldings(work).map((h) => h.id)).toEqual(['h1'])
    const b = audioBook(work, work.editions[0].holdings[0])
    expect(b.author).toBe('Ada Example')
    expect(b.timeline.duration).toBe(160)
    expect(b.timeline.tracks.map((t) => t.file.id)).toEqual(['t1', 't2'])
  })

  it('resumes a car pick at the saved place unless a later track was picked', () => {
    const tl = buildTimeline([file('a', 1, 80), file('b', 2, 80), file('c', 3, 80)])
    expect(resumeTarget(tl, 100, 0)).toBe(100)
    expect(resumeTarget(tl, 100, 1)).toBe(100)
    expect(resumeTarget(tl, 100, 2)).toBe(160)
    expect(resumeTarget(tl, null, 1)).toBe(80)
    expect(resumeTarget(tl, 238, 0)).toBe(0)
  })

  it('streams with the token, or plays the saved file', () => {
    const client = new BiblionoxClient('http://nas.local', 'tok', okFetch)
    const tracks = tracksFor(client, audioBook(work, work.editions[0].holdings[0]))
    expect(tracks[0]).toMatchObject({ id: trackId('h1', 't1'), url: 'http://nas.local/api/v2/files/t1?token=tok', artist: 'Ada Example', duration: 80 })
    expect(tracks[1].extraPayload).toMatchObject({ start: 80, index: 1 })
  })

  it('starts in the right track and seeks across tracks', async () => {
    const client = new BiblionoxClient('http://nas.local', 'tok', okFetch)
    ;(PlayerQueue.createPlaylist as jest.Mock).mockResolvedValue('p1')
    const book = audioBook(work, work.editions[0].holdings[0])
    await playBook(client, book, 100)
    expect(PlayerQueue.loadPlaylist).toHaveBeenCalledWith('p1', 1)
    expect(TrackPlayer.playSong).toHaveBeenCalledWith(trackId('h1', 't2'), 'p1')
    expect(TrackPlayer.seek).toHaveBeenLastCalledWith(20)
    await seekBook(30)
    expect(TrackPlayer.skipToIndex).toHaveBeenLastCalledWith(0)
    expect(TrackPlayer.seek).toHaveBeenLastCalledWith(30)
  })

  it('opens a paused book again on the next press when the server has moved to another address', async () => {
    const client = new BiblionoxClient('http://nas.local', 'tok', okFetch)
    ;(PlayerQueue.createPlaylist as jest.Mock).mockResolvedValue('p1')
    ;(PlayerQueue.getPlaylist as jest.Mock).mockReturnValue(null)
    await playBook(client, audioBook(work, work.editions[0].holdings[0]), 100)
    const at = playerState().position
    // Nothing tells the tests' player that it plays, so the book counts as loading; the state it reports settles that.
    const report = jest.mocked(TrackPlayer.onPlaybackStateChange).mock.calls[0][0] as (s: string) => void
    report('paused')
    client.moveTo('https://books.example.org')
    jest.mocked(TrackPlayer.playSong).mockClear()
    await addressMoved(client)
    expect(TrackPlayer.playSong).not.toHaveBeenCalled()
    await togglePlay()
    expect(TrackPlayer.playSong).toHaveBeenCalledTimes(1)
    const tracks = jest.mocked(PlayerQueue.addTracksToPlaylist).mock.lastCall![1] as { url: string }[]
    expect(tracks[0].url).toContain('https://books.example.org/')
    expect(playerState().position).toBe(at)
    // One that is playing goes on by itself.
    report('playing')
    await addressMoved(client)
    expect(TrackPlayer.playSong).toHaveBeenCalledTimes(2)
    report('paused')
  })
})

describe('car screens', () => {
  const books = [
    { holdingId: 'h1', playlistId: 'p1', title: 'Harbor Signal', author: 'Ada', fraction: 0.4, saved: true },
    { holdingId: 'h2', playlistId: 'p2', title: 'Orbit Notes', author: 'Bo', fraction: 0, saved: true },
    { holdingId: 'h3', playlistId: 'p3', title: 'Finished', author: 'Cy', fraction: 1, saved: false }
  ]
  it('lists books in progress and books on the phone for Android Auto', () => {
    const lib = androidAutoLibrary(books)
    expect(lib.rootItems.map((i) => i.children?.map((c) => c.playlistId))).toEqual([['p1'], ['p1', 'p2']])
  })
  it('lets CarPlay rows reach the app, so it can resume', () => {
    const root = carPlayRoot(books)
    const rows = root.templates.map((t) => (t.type === 'list' ? t.sections?.[0].items : []))
    expect(rows[0]).toEqual([expect.objectContaining({ id: 'h1', progress: 0.4 })])
    expect(rows[0]?.[0]).not.toHaveProperty('playlistId')
  })
})
