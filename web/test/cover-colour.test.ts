import { expect, it } from 'vitest'
import { strongest } from '../src/lib/coverColour'

const picture = (...parts: [number, number[]][]) => new Uint8ClampedArray(parts.flatMap(([n, c]) => Array(n).fill(c).flat()))

it('takes the colour there is most of, passing over greys', () => {
  expect(strongest(picture([80, [240, 240, 240, 255]], [15, [200, 30, 40, 255]], [5, [20, 40, 220, 255]]))).toBe('#c81e28')
})
it('has none for a grey, a see-through or a nearly grey picture', () => {
  expect(strongest(picture([100, [90, 95, 92, 255]]))).toBeNull()
  expect(strongest(picture([100, [255, 0, 0, 0]]))).toBeNull()
  expect(strongest(picture([1000, [90, 95, 92, 255]], [3, [255, 0, 0, 255]]))).toBeNull()
})
it('mixes shades of one hue', () => {
  expect(strongest(picture([10, [0, 200, 0, 255]], [10, [0, 100, 0, 255]]))).toBe('#00a700')
})
