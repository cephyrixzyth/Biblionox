import { episodeSkip } from '@biblionox/api-client'
import { expect, it } from 'vitest'

const skips = { start: 30, end: 20 }

it('jumps past the opening of an episode played from the start', () => {
  expect(episodeSkip(skips, 0.4, 600)).toEqual({ to: 30 })
  expect(episodeSkip(skips, 31, 600)).toBeNull()
})
it('ends at the closing part', () => {
  expect(episodeSkip(skips, 581, 600)).toEqual({ ended: true })
  expect(episodeSkip(skips, 579, 600)).toBeNull()
})
it('leaves alone an episode too short to skip in, or of unknown length', () => {
  expect(episodeSkip(skips, 0, 45)).toBeNull()
  expect(episodeSkip({ start: 0, end: 20 }, 100, 0)).toBeNull()
  expect(episodeSkip({ start: 30, end: 20 }, 0, 0)).toEqual({ to: 30 })
})
