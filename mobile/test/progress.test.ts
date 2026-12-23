import type { BiblionoxClient, ProgressUpdate } from '@biblionox/api-client'
import { claimPlaces } from '../src/places'
import { bestPosition, flushQueue, localPosition, pendingCount, progressSaver } from '../src/progress'
import { kv } from '../src/storage'

function fakeClient(fail = false) {
  const saved: ProgressUpdate[] = []
  const client = {
    saveProgress: jest.fn(async (u: ProgressUpdate) => {
      if (fail) throw new Error('offline')
      saved.push(u)
      return { at: new Date().toISOString(), fraction: u.fraction }
    })
  } as unknown as BiblionoxClient
  return { client, saved }
}

describe('whose places the phone holds', () => {
  it('puts one person\'s places aside when another signs in, and brings them back', () => {
    kv.set('progress.owner', null)
    claimPlaces('http://s|anna')
    kv.set('progress.local.h1', { holdingId: 'h1', fraction: 0.4, at: '2026-01-01T00:00:00.000Z' })
    kv.set('progress.queue', [{ holdingId: 'h1', fraction: 0.4, queuedAt: '2026-01-01T00:00:00.000Z' }])
    // The same person signing in again keeps everything.
    claimPlaces('http://s|anna')
    expect(localPosition('h1')?.fraction).toBe(0.4)

    claimPlaces('http://s|ben')
    expect(localPosition('h1')).toBeNull()
    expect(pendingCount()).toBe(0)

    claimPlaces('http://s|anna')
    expect(pendingCount()).toBe(1)
    claimPlaces('http://s|ben')
    kv.set('progress.queue', [])
  })
})

describe('progress', () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  it('skips a place without a fraction, which a book reports before its page has a size', async () => {
    const { client, saved } = fakeClient()
    const s = progressSaver(client, 'h-nan', 5000)
    s.update({ fraction: null as unknown as number, locator: 'first' })
    await jest.advanceTimersByTimeAsync(0)
    expect(saved).toEqual([])
    expect(localPosition('h-nan')).toBeNull()
    s.update({ fraction: 0.4, locator: 'second' })
    await jest.advanceTimersByTimeAsync(0)
    expect(saved).toMatchObject([{ fraction: 0.4 }])
  })

  it('batches updates and sends the newest', async () => {
    const { client, saved } = fakeClient()
    const s = progressSaver(client, 'h1', 5000)
    s.update({ fraction: 0.1, positionSec: 10 })
    s.update({ fraction: 0.2, positionSec: 20 })
    await jest.advanceTimersByTimeAsync(0)
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ holdingId: 'h1', fraction: 0.2, positionSec: 20 })
    expect(saved[0].device).toMatch(/Biblionox for/)
    expect(localPosition('h1')?.positionSec).toBe(20)
  })

  it('queues while offline and sends once back', async () => {
    const offline = fakeClient(true)
    const s = progressSaver(offline.client, 'h2')
    s.update({ fraction: 0.5, locator: 'epubcfi(/6/4!/4/2)' })
    await s.flush()
    expect(pendingCount()).toBe(1)
    const online = fakeClient()
    await flushQueue(online.client)
    expect(online.saved).toEqual([expect.objectContaining({ holdingId: 'h2', locator: 'epubcfi(/6/4!/4/2)' })])
    expect(pendingCount()).toBe(0)
  })

  it('sends each waiting place once when two flushes start together', async () => {
    const offline = fakeClient(true)
    const s = progressSaver(offline.client, 'h4')
    s.update({ fraction: 0.6 })
    await s.flush()
    expect(pendingCount()).toBe(1)
    const online = fakeClient()
    await Promise.all([flushQueue(online.client), flushQueue(online.client)])
    expect(online.saved.filter((u) => u.holdingId === 'h4')).toHaveLength(1)
    expect(pendingCount()).toBe(0)
  })

  it('prefers whichever position is newer', () => {
    const { client } = fakeClient()
    progressSaver(client, 'h3').update({ fraction: 0.4, positionSec: 40 })
    const older = { fraction: 0.9, positionSec: 90, locator: null, finished: false, device: 'web', at: '2000-01-01T00:00:00.000Z' }
    expect(bestPosition('h3', older).positionSec).toBe(40)
    const newer = { ...older, at: '2999-01-01T00:00:00.000Z' }
    expect(bestPosition('h3', newer).positionSec).toBe(90)
    expect(bestPosition('none', undefined)).toEqual({ fraction: 0, positionSec: null, locator: null })
  })
})
