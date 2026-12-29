import type { BiblionoxClient } from '@biblionox/api-client'
import { getNetworkStateAsync } from 'expo-network'
import { bookDone, downloadRules, mayDownload, setDownloadRules, tidyDownloads } from '../src/downloadRules'
import { removeHolding, savedBook, saveHolding } from '../src/downloads'
import { kv } from '../src/storage'

jest.mock('expo-network', () => ({ NetworkStateType: { CELLULAR: 'CELLULAR', WIFI: 'WIFI' }, getNetworkStateAsync: jest.fn(async () => ({ type: 'WIFI', isConnected: true })) }))
jest.mock('../src/downloads', () => ({ savedBook: jest.fn(), removeHolding: jest.fn(), saveHolding: jest.fn(async () => undefined) }))

const on = (type: string) => jest.mocked(getNetworkStateAsync).mockResolvedValue({ type, isConnected: true } as never)
const work = { id: 'w2', title: 'Two', editions: [{ format: 'ebook', holdings: [{ id: 'h2', files: [{ id: 'f' }] }] }] }
const client = { comicNeighbours: jest.fn(async () => ({ list: null, previous: null, next: { workId: 'w2', holdingId: 'h2', title: 'Two', position: '2' } })), work: jest.fn(async () => work) } as unknown as BiblionoxClient

beforeEach(() => {
  jest.clearAllMocks()
  kv.set('downloads.pending', null)
  kv.remove('progress.local.h1')
  setDownloadRules({ wifiOnly: false, removeFinished: false, saveNext: false })
  jest.mocked(savedBook).mockImplementation((id) => (id === 'h1' ? ({ holdingId: 'h1', workId: 'w1', format: 'ebook' } as never) : null))
  on('WIFI')
})

it('does nothing by itself until asked to', async () => {
  bookDone('h1')
  await tidyDownloads(client)
  expect(removeHolding).not.toHaveBeenCalled()
  expect(saveHolding).not.toHaveBeenCalled()
  expect(downloadRules()).toEqual({ wifiOnly: false, removeFinished: false, saveNext: false })
})

it('keeps to Wi-Fi when told to', async () => {
  on('CELLULAR')
  expect(await mayDownload()).toBe(true)
  setDownloadRules({ wifiOnly: true })
  expect(await mayDownload()).toBe(false)
  on('WIFI')
  expect(await mayDownload()).toBe(true)
})

it('saves the next book of the series and takes the finished one off', async () => {
  setDownloadRules({ saveNext: true, removeFinished: true })
  bookDone('h1')
  // Still open in the player: it goes later.
  await tidyDownloads(client, 'h1')
  expect(client.comicNeighbours).toHaveBeenCalledWith('h1', undefined, 'ebook')
  expect(saveHolding).toHaveBeenCalledWith(client, work, work.editions[0].holdings[0], 'ebook')
  expect(removeHolding).not.toHaveBeenCalled()
  await tidyDownloads(client)
  expect(removeHolding).toHaveBeenCalledWith('h1')
  expect(saveHolding).toHaveBeenCalledTimes(1)
})

it('waits for Wi-Fi to save the next book', async () => {
  setDownloadRules({ saveNext: true, wifiOnly: true })
  on('CELLULAR')
  bookDone('h1')
  await tidyDownloads(client)
  expect(saveHolding).not.toHaveBeenCalled()
  on('WIFI')
  await tidyDownloads(client)
  expect(saveHolding).toHaveBeenCalledTimes(1)
})

it('keeps a finished book that was started again', async () => {
  setDownloadRules({ removeFinished: true })
  bookDone('h1')
  kv.set('progress.local.h1', { fraction: 0.1, finished: false })
  await tidyDownloads(client)
  expect(removeHolding).not.toHaveBeenCalled()
})

it('leaves alone a finished book that was never saved', async () => {
  setDownloadRules({ removeFinished: true, saveNext: true })
  bookDone('h9')
  await tidyDownloads(client)
  expect(client.comicNeighbours).not.toHaveBeenCalled()
  expect(removeHolding).not.toHaveBeenCalled()
})
