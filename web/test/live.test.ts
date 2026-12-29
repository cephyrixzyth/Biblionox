import { expect, it } from 'vitest'
import { deviceName, newId, placeNow } from '../src/player/live'

it('works out where a player is by now', () => {
  expect(placeNow({ playing: true, position: 10, rate: 1.5 }, 1000, 5000)).toBe(16)
  expect(placeNow({ playing: false, position: 10, rate: 1.5 }, 1000, 5000)).toBe(10)
})
it('names a browser and what it runs on', () => {
  expect(deviceName('Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36')).toBe('Chrome · Android')
  expect(deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Version/17.0 Safari/604.1')).toBe('Safari · iPhone')
  expect(deviceName('')).toBe('Biblionox')
})
it('makes ids the server takes', () => {
  expect(newId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  expect(newId()).not.toBe(newId())
})
