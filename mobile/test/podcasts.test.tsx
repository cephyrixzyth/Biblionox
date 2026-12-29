import { BiblionoxClient, type PodcastEpisode } from '@biblionox/api-client'
import { fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library'
import { PlayerQueue, TrackPlayer } from 'react-native-nitro-player'
import { episodeBook } from '../src/player/book'
import { bookEnded, playBook, playerState, saveSettings } from '../src/player/controller'
import { plainNotes } from '../src/podcasts'
import { episodePlace, episodeSaver, flushEpisodes, forgetEpisode, pendingCount } from '../src/progress'

const episode = (id: string, more: Partial<PodcastEpisode> = {}): PodcastEpisode => ({
  id,
  podcastId: 'p1',
  podcastTitle: 'Night Harbor',
  title: `Ep. ${id}`,
  description: '<p>Tea &amp; tides</p>',
  publishedAt: '2026-02-03T00:00:00.000Z',
  durationSec: 600,
  season: null,
  episode: null,
  episodeType: null,
  imageUrl: null,
  link: null,
  chaptersUrl: null,
  transcriptUrl: null,
  explicit: false,
  status: 'new',
  error: null,
  downloaded: false,
  size: 10,
  audioUrl: `/api/v2/podcasts/episodes/${id}/audio`,
  progress: null,
  ...more
})

const show = { id: 'p1', title: 'Night Harbor', author: 'Ada', description: null, imageUrl: null, autoDownload: false, subscribed: true, unplayed: 2 }
const effective = { speed: 1, volumeBoost: 1, skipSilence: true, smartRewind: true, shakeToExtend: true, skipBack: 30, skipForward: 30, autoAdvance: true }

/** A server stand-in that records what it was sent; `down` makes saves fail. */
function server() {
  const state = { down: false, chapters: null as null | { title: string; start: number; end: number | null }[], skips: { start: 0, end: 0 }, episodes: [episode('1', { progress: { positionSec: 120, durationSec: 600, finished: false, updatedAt: '2026-02-04T00:00:00.000Z' } }), episode('2')] }
  const calls: { method: string; path: string; body: Record<string, unknown> | null }[] = []
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    const { pathname: path } = new URL(String(url))
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : null
    calls.push({ method, path, body })
    if (state.down) throw new Error('offline')
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } })
    if (path === '/api/v2/podcasts') return json({ enabled: true, podcasts: [show] })
    if (path === '/api/v2/podcasts/p1/skips') return json(state.skips)
    if (path === '/api/v2/podcasts/p1') return json({ ...show, total: 2, episodes: state.episodes })
    if (path === '/api/v2/podcasts/episodes/in-progress') return json({ episodes: [state.episodes[0]] })
    if (path === '/api/v2/podcasts/episodes/recent') return json({ episodes: state.episodes })
    if (path.endsWith('/progress')) return json({ positionSec: 0, durationSec: null, finished: false, ...body })
    if (path.endsWith('/chapters')) return state.chapters ? json({ chapters: state.chapters }) : json({ error: 'Not found' }, 404)
    if (path.endsWith('/transcript')) return json({ cues: [{ start: 0, end: 4, speaker: 'Ada', text: 'Good evening.' }, { start: 4, end: 9, speaker: 'Ada', text: 'The tide is in.' }] })
    const one = /^\/api\/v2\/podcasts\/episodes\/(\w+)$/.exec(path)
    if (one) {
      const e = state.episodes.find((x) => x.id === one[1])
      return e ? json(e) : json({ error: 'Episode not found' }, 404)
    }
    if (path.startsWith('/api/v2/listening/settings')) return json({ defaults: {}, book: {}, effective })
    return json({})
  }) as unknown as typeof fetch
  return { client: new BiblionoxClient('http://nas.local', 'tok', fetchImpl), calls, state }
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0))
}
const progressEvent = (position: number, length: number) => ((TrackPlayer.onPlaybackProgressChange as jest.Mock).mock.calls.at(-1)[0] as (p: number, l: number) => void)(position, length)

let mockClient: BiblionoxClient
jest.mock('../src/session', () => ({ ...jest.requireActual('../src/session'), useSession: () => ({ client: mockClient, user: { id: 'u1', username: 'ada', role: 'user' } }) }))

beforeEach(() => {
  ;(PlayerQueue.createPlaylist as jest.Mock).mockResolvedValue('pl')
  for (const id of ['1', '2', '3']) forgetEpisode(id)
})

it('shows notes as plain text', () => {
  expect(plainNotes('<p>Tea &amp; tides&#8217;</p><script>x()</script>')).toBe('Tea & tides’')
  expect(plainNotes('&#99999999;ok &unknown;')).toBe('ok &unknown;')
  expect(plainNotes('abcdef', 3)).toBe('abc…')
})

describe('playing an episode', () => {
  it("skips a show's opening from the start, and stops where its ending begins", async () => {
    const { client, calls, state } = server()
    state.skips = { start: 30, end: 20 }
    await playBook(client, episodeBook(episode('2')), 0)
    await settle()
    progressEvent(0.5, 600)
    await settle()
    expect(TrackPlayer.seek).toHaveBeenLastCalledWith(30)
    ;(TrackPlayer.pause as jest.Mock).mockClear()
    progressEvent(581, 600)
    await settle()
    expect(TrackPlayer.pause).toHaveBeenCalledTimes(1)
    expect(calls.some((c) => c.path.endsWith('/episodes/2/progress') && c.body?.finished === true)).toBe(true)
    // Pressing play again hears the ending out.
    progressEvent(583, 600)
    await settle()
    expect(TrackPlayer.pause).toHaveBeenCalledTimes(1)
  })

  it('leaves the opening alone when an episode is picked up partway or rewound', async () => {
    const { client, state } = server()
    state.skips = { start: 30, end: 0 }
    await playBook(client, episodeBook(episode('2')), 12)
    await settle()
    ;(TrackPlayer.seek as jest.Mock).mockClear()
    progressEvent(13, 600)
    progressEvent(2, 600)
    await settle()
    expect(TrackPlayer.seek).not.toHaveBeenCalled()
  })

  it('takes the length from the audio when the feed has none or has it wrong', async () => {
    const { client, calls } = server()
    await playBook(client, episodeBook(episode('3', { durationSec: null })), 90)
    expect(TrackPlayer.seek).toHaveBeenLastCalledWith(90)
    progressEvent(95, 1000)
    expect(playerState().book?.timeline.duration).toBe(1000)
    expect(playerState().position).toBe(95)
    await settle()
    expect(calls.find((c) => c.path.endsWith('/3/progress'))?.body).toMatchObject({ positionSec: 95, durationSec: 1000, finished: false })
    // Nothing about an episode is sent to the endpoints for books.
    expect(calls.map((c) => c.path).filter((p) => p.includes('/progress') && !p.includes('podcasts'))).toEqual([])
  })

  it('shows the chapters of the show, and keeps them when the length is corrected', async () => {
    const { client, state } = server()
    state.chapters = [
      { title: 'Hello', start: 5, end: 60 },
      { title: 'Tides', start: 60, end: null },
      { title: 'Cut later', start: 5000, end: null }
    ]
    await playBook(client, episodeBook(episode('3', { durationSec: 600 })), 0)
    await settle()
    const marks = () => playerState().book?.timeline.chapters
    expect(marks()).toEqual([
      { title: 'Hello', start: 0, end: 60 },
      { title: 'Tides', start: 60, end: 600 }
    ])
    progressEvent(70, 900)
    expect(marks()?.[1]).toEqual({ title: 'Tides', start: 60, end: 900 })
    // A server without chapters: one piece, as before.
    state.chapters = null
    await playBook(client, episodeBook(episode('2')), 0)
    await settle()
    expect(marks()).toHaveLength(1)
  })

  it('does not end early when the feed says it is shorter than it is', async () => {
    const { client, calls } = server()
    await playBook(client, episodeBook(episode('3', { durationSec: 100 })), 0)
    progressEvent(100, 900)
    await settle()
    expect(calls.some((c) => c.body?.finished)).toBe(false)
  })

  it('marks it played at the end and leaves Up next alone', async () => {
    const { client, calls } = server()
    await playBook(client, episodeBook(episode('3')), 0)
    await bookEnded()
    expect(calls.filter((c) => c.path.endsWith('/3/progress')).at(-1)?.body).toMatchObject({ positionSec: 600, finished: true })
    expect(calls.some((c) => c.path.includes('queue'))).toBe(false)
  })

  it('keeps a speed for the show on the phone, and asks for no pauses', async () => {
    const { client, calls } = server()
    await playBook(client, episodeBook(episode('1')), 0)
    await saveSettings({ speed: 2 }, 'book')
    await playBook(client, episodeBook(episode('2')), 0)
    await settle()
    expect(playerState().speed).toBe(2)
    expect(calls.some((c) => c.method === 'PATCH' || c.path.includes('pauses') || c.path.includes('podcast:'))).toBe(false)
  })
})

describe('places', () => {
  it('keeps a place saved offline and sends it later, unless the server has a newer one', async () => {
    const { client, calls, state } = server()
    const before = pendingCount()
    state.down = true
    const s = episodeSaver(client, '1')
    s.update({ fraction: 0.5, positionSec: 300 })
    await s.flush()
    expect(pendingCount()).toBe(before + 1)
    expect(episodePlace(state.episodes[0])).toEqual({ positionSec: 300, finished: false })
    state.down = false
    calls.length = 0
    await flushEpisodes(client)
    expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ positionSec: 300 })
    expect(pendingCount()).toBe(before)

    state.down = true
    s.update({ fraction: 0.6, positionSec: 360 })
    await s.flush()
    state.down = false
    calls.length = 0
    state.episodes[0].progress = { positionSec: 500, durationSec: 600, finished: false, updatedAt: '2999-01-01T00:00:00.000Z' }
    await flushEpisodes(client)
    expect(calls.some((c) => c.method === 'POST')).toBe(false)
    expect(pendingCount()).toBe(before)
    expect(episodePlace(state.episodes[0]).positionSec).toBe(500)
  })
})

describe('podcast screens', () => {
  it('lists shows and started episodes, and resumes one', async () => {
    const { client } = server()
    mockClient = client
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Podcasts = require('../app/podcasts/index').default
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Show = require('../app/podcasts/[id]').default
    await renderRouter({ 'podcasts/index': Podcasts, 'podcasts/[id]': Show, player: () => null }, { initialUrl: '/podcasts' })
    expect(await screen.findByText('2 unplayed')).toBeTruthy()
    // Started episodes aren't listed a second time under new ones.
    expect(screen.getAllByText('Ep. 1')).toHaveLength(1)
    expect(screen.getAllByText('Tea & tides')).toHaveLength(2)
    await fireEvent.press(screen.getByTestId('play-1'))
    await waitFor(() => expect(TrackPlayer.playSong).toHaveBeenLastCalledWith('episode:1:1', expect.any(String)))
    await waitFor(() => expect(TrackPlayer.seek).toHaveBeenLastCalledWith(120))
  })

  it('marks an episode played and unfollows a show', async () => {
    const { client, calls } = server()
    mockClient = client
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Show = require('../app/podcasts/[id]').default
    await renderRouter({ 'podcasts/[id]': Show, player: () => null }, { initialUrl: '/podcasts/p1' })
    await fireEvent.press(await screen.findByTestId('played-2'))
    await screen.findByText('Mark unplayed')
    expect(calls.find((c) => c.path.endsWith('/2/progress'))?.body).toEqual({ finished: true })
    await fireEvent.press(screen.getByTestId('unfollow'))
    await screen.findByTestId('follow')
    expect(calls.some((c) => c.method === 'DELETE' && c.path === '/api/v2/podcasts/p1/subscription')).toBe(true)
  })
})

it('shows the transcript and plays from the line touched', async () => {
  const { client } = server()
  mockClient = client
  await playBook(client, episodeBook(episode('3', { transcriptUrl: 'https://x.test/t.vtt' })), 0)
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  await renderRouter({ player: require('../app/player').default }, { initialUrl: '/player' })
  await fireEvent.press(await screen.findByTestId('transcript'))
  expect(await screen.findByText(/Good evening/)).toBeTruthy()
  await fireEvent.press(screen.getByTestId('cue-1'))
  await waitFor(() => expect(TrackPlayer.seek).toHaveBeenLastCalledWith(4))
})
