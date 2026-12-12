import { BiblionoxClient, type FileInfo, type WorkDetail } from '@biblionox/api-client'
import { Accelerometer } from 'expo-sensors'
import { Equalizer, PlayerQueue, TrackPlayer } from 'react-native-nitro-player'
import { audioBook } from '../src/player/book'
import { bookEnded, playBook, playerState, saveSettings, setSleep, togglePlay } from '../src/player/controller'
import { isShake } from '../src/player/shake'

type Sensor = typeof Accelerometer & { emit: (r: { x: number; y: number; z: number }) => void; listenerCount: () => number }
const sensor = Accelerometer as Sensor

const file = (id: string, trackIndex: number, durationSec: number): FileInfo => ({ id, name: `${id}.mp3`, format: 'mp3', mime: 'audio/mpeg', size: 1, trackIndex, durationSec, chapters: null, url: `/api/v2/files/${id}` })

const work = (id: string, holdingId: string): WorkDetail => ({
  id,
  title: `Book ${id}`,
  subtitle: null,
  sortTitle: null,
  language: 'en',
  contributors: [],
  series: [],
  formats: ['audiobook'],
  addedAt: '2026-01-01T00:00:00Z',
  description: null,
  editions: [{ id: `e-${id}`, format: 'audiobook', language: 'en', publisher: null, releaseDate: null, isbn: null, durationSec: 100, contributors: [], holdings: [{ id: holdingId, kind: 'local', libraryId: 'l1', store: null, room: null, shelf: null, files: [file(`f-${id}`, 1, 100)] }] }]
})

/** A server stand-in that answers what the player asks and records what it was sent. */
function server() {
  const calls: { method: string; path: string; body: unknown }[] = []
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname
    const method = init?.method ?? 'GET'
    calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : null })
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } })
    if (path === '/api/v2/listening/settings/w1' || path === '/api/v2/listening/settings') return json({ defaults: {}, book: {}, effective: { speed: 1.5, volumeBoost: 2, skipSilence: false, smartRewind: true, shakeToExtend: true, skipBack: 30, skipForward: 30, autoAdvance: true } })
    if (path.startsWith('/api/v2/listening/settings')) return json({ defaults: {}, book: {}, effective: { speed: 1, volumeBoost: 1, skipSilence: false, smartRewind: true, shakeToExtend: true, skipBack: 30, skipForward: 30, autoAdvance: true } })
    if (path === '/api/v2/queue/advance') return json({ next: { workId: 'w2', holdingId: 'h2' } })
    if (path === '/api/v2/works/w2') return json(work('w2', 'h2'))
    return json({})
  }) as unknown as typeof fetch
  return { client: new BiblionoxClient('http://nas.local', 'tok', fetchImpl), calls }
}

const settle = () => new Promise((r) => setTimeout(r, 0))

describe('shakes', () => {
  it('counts a few strong jolts in a short time, not one bump or gravity', () => {
    const at = 10_000
    const still = { x: 0, y: 0, z: 1, at }
    const jolt = (dt: number) => ({ x: 2, y: 0.5, z: 1, at: at - dt })
    expect(isShake([still, still, still], at)).toBe(false)
    expect(isShake([jolt(100)], at)).toBe(false)
    expect(isShake([jolt(300), jolt(200), jolt(100)], at)).toBe(true)
    expect(isShake([jolt(3000), jolt(2500), jolt(100)], at)).toBe(false)
  })
})

describe('player extras', () => {
  beforeEach(() => {
    ;(PlayerQueue.createPlaylist as jest.Mock).mockResolvedValue('p1')
  })

  it('uses the book speed and volume boost from the server', async () => {
    const { client } = server()
    await playBook(client, audioBook(work('w1', 'h1'), work('w1', 'h1').editions[0].holdings[0]), 0)
    await settle()
    await settle()
    expect(playerState().speed).toBe(1.5)
    expect(TrackPlayer.setPlaybackSpeed).toHaveBeenLastCalledWith(1.5)
    expect(Equalizer.setEnabled).toHaveBeenLastCalledWith(true)
    expect(Equalizer.setAllBandGains).toHaveBeenLastCalledWith(Array(10).fill(6))
  })

  it('saves a speed change for this book', async () => {
    const { client, calls } = server()
    await playBook(client, audioBook(work('w1', 'h1'), work('w1', 'h1').editions[0].holdings[0]), 0)
    await saveSettings({ speed: 2 }, 'book')
    expect(calls.find((c) => c.method === 'PATCH')).toMatchObject({ path: '/api/v2/listening/settings/w1', body: { speed: 2 } })
  })

  it('goes back a little after a long pause', async () => {
    const { client } = server()
    await playBook(client, audioBook(work('w1', 'h1'), work('w1', 'h1').editions[0].holdings[0]), 50)
    jest.useFakeTimers({ now: Date.now() })
    try {
      const state = (TrackPlayer.onPlaybackStateChange as jest.Mock).mock.calls.at(-1)[0] as (s: string) => void
      state('paused')
      jest.setSystemTime(Date.now() + 10 * 60_000)
      ;(TrackPlayer.seek as jest.Mock).mockClear()
      await togglePlay()
      expect(TrackPlayer.seek).toHaveBeenLastCalledWith(30)
    } finally {
      jest.useRealTimers()
    }
  })

  it('restarts the sleep timer when the phone is shaken', () => {
    jest.useFakeTimers({ now: 1_000_000 })
    try {
      setSleep(10)
      expect(sensor.listenerCount()).toBe(1)
      jest.setSystemTime(1_000_000 + 9 * 60_000)
      for (let i = 0; i < 3; i++) sensor.emit({ x: 2.5, y: 0, z: 1 })
      const sleep = playerState().sleep
      expect(sleep?.kind === 'minutes' && sleep.until).toBe(1_000_000 + 19 * 60_000)
      setSleep('off')
      expect(sensor.listenerCount()).toBe(0)
    } finally {
      jest.useRealTimers()
    }
  })

  it('plays the next book in Up next when one ends', async () => {
    const { client, calls } = server()
    await playBook(client, audioBook(work('w1', 'h1'), work('w1', 'h1').editions[0].holdings[0]), 0)
    await bookEnded()
    expect(calls.find((c) => c.path === '/api/v2/queue/advance')?.body).toEqual({ finishedWorkId: 'w1' })
    expect(playerState().book?.workId).toBe('w2')
    // A second end signal for the same book does nothing more.
    await bookEnded()
    expect(calls.filter((c) => c.path === '/api/v2/queue/advance')).toHaveLength(2)
  })
})
